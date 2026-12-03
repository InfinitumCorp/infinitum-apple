#!/usr/bin/env python3
"""Guards the store rule that Amazon Cognito is not a sign-in path (store rules, section 0).

Sign-in is Cumulus ID only. This repo must not carry any Cognito sign-in: no buttons, no
"cognito" provider entries, no COGNITO_* settings or env examples, no Amplify/Cognito SDK,
and no docs that offer it. Unrelated AWS use (S3, SES and the like) is not matched.

Scans every text file in the repo (skipping build output, git data and the progress log,
which records this rule in prose). Reads the committed tree with the standard library only:
    python3 scripts/test_no_cognito.py
"""
from __future__ import annotations

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Cognito in any spelling: the service name, its env prefix, its SDK or hosted-UI domain.
FORBIDDEN = [
    re.compile(r"cognito", re.IGNORECASE),
]

# Folders that hold generated output or git data, not shipped source.
SKIP_DIRS = {".git", ".build", "build", "DerivedData", "node_modules"}

# These name the rule or the guard, and are allowed to. The guard itself, the progress log,
# the Swift test that asserts the provider list never offers Cognito, and the CI workflow
# whose step runs this guard by its file name.
SKIP_FILES = {
    "scripts/test_no_cognito.py",
    "PROGRESS.md",
    "PROGRESS-archive-rounds-1-61.md",
    "Packages/InfinitumKit/Tests/InfinitumKitTests/SignInProvidersTests.swift",
    "Packages/InfinitumKit/Tests/InfinitumKitTests/AppModelProvidersTests.swift",
    ".github/workflows/apple.yml",
}


def text_files(root: Path = ROOT) -> list[Path]:
    """Every text file in the repo, skipping build folders, git data and binary assets."""
    files: list[Path] = []
    for path in root.rglob("*"):
        if not path.is_file():
            continue
        rel = path.relative_to(root)
        if any(part in SKIP_DIRS for part in rel.parts):
            continue
        if rel.as_posix() in SKIP_FILES:
            continue
        with path.open("rb") as handle:
            head = handle.read(4096)
        if b"\0" in head:  # binary (PNG, zip, and the like): no sign-in code can live there
            continue
        files.append(path)
    return sorted(files)


def findings(patterns: list[re.Pattern], text: str) -> list[str]:
    """The text of every pattern that matches in the given text."""
    return [p.pattern for p in patterns if p.search(text)]


def scan(root: Path = ROOT) -> dict[str, list[str]]:
    """Map each file (relative path) that mentions Cognito to the patterns it hits."""
    hits: dict[str, list[str]] = {}
    for path in text_files(root):
        text = path.read_text(encoding="utf-8", errors="replace")
        matched = findings(FORBIDDEN, text)
        if matched:
            hits[path.relative_to(root).as_posix()] = matched
    return hits


class NoCognitoTests(unittest.TestCase):
    def test_no_cognito_sign_in_in_the_repo(self):
        self.assertEqual(scan(), {})

    def test_scan_covers_the_shipped_sources(self):
        files = [p.relative_to(ROOT).as_posix() for p in text_files()]
        self.assertIn("project.yml", files)
        self.assertTrue(any(f.endswith(".swift") for f in files), "no Swift sources found")
        self.assertTrue(any(f.endswith(".py") for f in files), "no Python scripts found")

    def test_checker_flags_cognito_in_any_spelling(self):
        # Self-test: each form of the service name must be caught.
        self.assertTrue(findings(FORBIDDEN, "signIn(provider: .cognito)"))
        self.assertTrue(findings(FORBIDDEN, "COGNITO_USER_POOL_ID=eu-west-1_abc"))
        self.assertTrue(findings(FORBIDDEN, "https://auth.Amazon Cognito.example"))
        self.assertTrue(findings(FORBIDDEN, "import AWSCognitoIdentityProvider"))

    def test_checker_ignores_unrelated_aws_and_cumulus_id(self):
        # Unrelated AWS use and the Cumulus ID sign-in are not Cognito, so they pass.
        ok = "Upload to S3 via SES. Sign in with Cumulus ID, Google or Apple."
        self.assertEqual(findings(FORBIDDEN, ok), [])

    def test_scan_flags_a_planted_file(self):
        # Self-test on a throwaway tree: the file scan reports a planted Cognito line.
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            (base / "config.env.example").write_text("COGNITO_CLIENT_ID=\n", encoding="utf-8")
            (base / "clean.txt").write_text("Cumulus ID only\n", encoding="utf-8")
            hits = scan(base)
            self.assertEqual(list(hits), ["config.env.example"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
