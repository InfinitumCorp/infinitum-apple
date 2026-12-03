#!/usr/bin/env python3
"""Guards the store rules for sign-in in the app and extension sources.

Rules checked (from the store launch rules, section 1 and the brief):
- Sign-in is Cumulus ID only. No app ships its own Google or Apple SDK login, and no app
  uses Apple's authorization controller directly.
- There are no app-local passwords or PINs: no secure text fields and no password inputs.
- No direct "Continue with Google" or "Sign in with Apple" button is hard-coded yet. Those
  appear only after Cumulus ID accepts `provider=`, and the providers list decides them.
  When that task lands, update DIRECT_BUTTON_TEXT on purpose, with the same review.

Reads the committed sources with the standard library only:
    python3 scripts/test_sign_in_rules.py
"""
from __future__ import annotations

import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Source roots that ship in the apps and extensions.
SOURCE_ROOTS = ["Apps", "Packages", "Extensions"]

# File types that can carry sign-in code. Docs and JSON data are not scanned.
SOURCE_SUFFIXES = {".swift", ".js", ".mjs", ".ts", ".tsx", ".html", ".css", ".plist", ".entitlements"}

# Own SDK or direct provider logins that apps must not add.
FORBIDDEN_SDK = [
    re.compile(r"\bGoogleSignIn\b"),
    re.compile(r"\bGIDSignIn\b"),
    re.compile(r"\bASAuthorizationAppleIDProvider\b"),
    re.compile(r"\bASAuthorizationController\b"),
    re.compile(r"accounts\.google\.com/o/oauth2"),
    re.compile(r"appleid\.apple\.com/auth"),
]

# App-local credential entry. Sign-in is Cumulus ID only.
FORBIDDEN_LOCAL_CREDENTIALS = [
    re.compile(r"\bSecureField\b"),
    re.compile(r"""type\s*=\s*["']password["']""", re.IGNORECASE),
    re.compile(r"\bPIN\b"),
    re.compile(r"\bpasscode\b", re.IGNORECASE),
]

# Button labels that would be a direct provider choice. Not allowed until the provider hint exists.
DIRECT_BUTTON_TEXT = [
    re.compile(r"Continue with Google", re.IGNORECASE),
    re.compile(r"Sign in with Apple", re.IGNORECASE),
]


SIGN_IN_COPY = "Use your Cumulus ID, Google or Apple account."
SIGN_IN_COPY_FILES = [
    "Packages/InfinitumKit/Sources/InfinitumKit/Screens.swift",
    "Extensions/Architect/Resources/src/options.js",
    "Extensions/Architect/Resources/src/options.html",
]


def source_files(root: Path = ROOT) -> list[Path]:
    """Every source file under the shipped roots, skipping generated and build folders."""
    files: list[Path] = []
    for name in SOURCE_ROOTS:
        base = root / name
        if not base.is_dir():
            continue
        for path in base.rglob("*"):
            if not path.is_file() or path.suffix.lower() not in SOURCE_SUFFIXES:
                continue
            if any(part in {"node_modules", ".build", "build", "DerivedData"} for part in path.parts):
                continue
            files.append(path)
    return sorted(files)


def findings(patterns: list[re.Pattern], text: str) -> list[str]:
    """The text of every pattern that matches in the given source text."""
    return [p.pattern for p in patterns if p.search(text)]


def scan(root: Path = ROOT) -> dict[str, list[str]]:
    """Map each offending file (relative path) to the rule patterns it hits."""
    hits: dict[str, list[str]] = {}
    for path in source_files(root):
        text = path.read_text(encoding="utf-8", errors="replace")
        matched = findings(FORBIDDEN_SDK + FORBIDDEN_LOCAL_CREDENTIALS + DIRECT_BUTTON_TEXT, text)
        if matched:
            hits[str(path.relative_to(root))] = matched
    return hits


class SignInRulesTests(unittest.TestCase):
    def test_no_app_ships_its_own_google_or_apple_login(self):
        sdk_hits = {
            path: [p for p in findings(FORBIDDEN_SDK, text)]
            for path, text in self._texts().items()
        }
        self.assertEqual({k: v for k, v in sdk_hits.items() if v}, {})

    def test_no_app_local_passwords_or_pins(self):
        local_hits = {
            path: [p for p in findings(FORBIDDEN_LOCAL_CREDENTIALS, text)]
            for path, text in self._texts().items()
        }
        self.assertEqual({k: v for k, v in local_hits.items() if v}, {})

    def test_no_direct_provider_buttons_before_the_provider_hint(self):
        button_hits = {
            path: [p for p in findings(DIRECT_BUTTON_TEXT, text)]
            for path, text in self._texts().items()
        }
        self.assertEqual({k: v for k, v in button_hits.items() if v}, {})

    def test_sign_in_screens_name_google_and_apple(self):
        # Store rule 1: until the provider hint exists, the sign-in screen names
        # Google and Apple (as part of the Cumulus ID flow), without buttons.
        for rel in SIGN_IN_COPY_FILES:
            text = (ROOT / rel).read_text(encoding="utf-8")
            with self.subTest(file=rel):
                self.assertIn(SIGN_IN_COPY, text)

    def test_scan_covers_the_shipped_sources(self):
        files = source_files()
        self.assertTrue(any(p.suffix == ".swift" for p in files), "no Swift sources found")
        self.assertTrue(any(p.suffix == ".js" for p in files), "no JavaScript sources found")

    def test_checker_flags_each_rule(self):
        # Self-test: the patterns must catch what they are meant to catch.
        self.assertTrue(findings(FORBIDDEN_SDK, "import GoogleSignIn"))
        self.assertTrue(findings(FORBIDDEN_SDK, "let c = ASAuthorizationAppleIDProvider()"))
        self.assertTrue(findings(FORBIDDEN_LOCAL_CREDENTIALS, "SecureField(\"Password\", text: $pw)"))
        self.assertTrue(findings(FORBIDDEN_LOCAL_CREDENTIALS, '<input type="password">'))
        self.assertTrue(findings(FORBIDDEN_LOCAL_CREDENTIALS, "Enter your PIN"))
        self.assertTrue(findings(DIRECT_BUTTON_TEXT, "<button>Continue with Google</button>"))
        self.assertTrue(findings(DIRECT_BUTTON_TEXT, "Sign in with Apple"))

    def test_checker_accepts_the_cumulus_id_wording(self):
        ok = "Use your Cumulus ID, Google or Apple account. Sign in with Cumulus ID."
        self.assertEqual(findings(FORBIDDEN_SDK + FORBIDDEN_LOCAL_CREDENTIALS + DIRECT_BUTTON_TEXT, ok), [])

    def _texts(self) -> dict[str, str]:
        return {
            str(p.relative_to(ROOT)): p.read_text(encoding="utf-8", errors="replace")
            for p in source_files()
        }


if __name__ == "__main__":
    unittest.main(verbosity=2)
