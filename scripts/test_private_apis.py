#!/usr/bin/env python3
"""Guards the "no private APIs" rule in the store launch rules (section 4).

Apple rejects an app that calls a private API (guideline 2.5.1). This check scans the Swift
sources that ship in the apps and extensions and fails on the usual ways a private API is
reached by name:
- `dlsym(`: looks a symbol up at runtime;
- `NSClassFromString`, `NSSelectorFromString` or `Selector` given a name that starts with an
  underscore (Apple's private classes and methods are named with a leading `_`);
- `valueForKey` / `value(forKey:)` / `setValue(... forKey:)` given a `_` key;
- `performSelector`, `objc_getClass` and the MobileGestalt / LaunchServices / SpringBoard
  (`SBS...`) entry points.

It is a best-effort text scan, so a missing match is not proof that no private API is used.
Re-check it when new platform code is added.

Reads the committed sources with the standard library only:
    python3 scripts/test_private_apis.py
"""
from __future__ import annotations

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Source roots that ship in the apps and extensions (same set as the purpose-string guard).
SOURCE_ROOTS = ["Apps", "Packages", "Extensions", "Shell"]
SOURCE_SUFFIXES = {".swift"}

# Pattern -> short reason. Each pattern is matched against the full Swift source text.
PRIVATE_API_PATTERNS: dict[str, str] = {
    r"\bdlsym\s*\(": "runtime symbol lookup with dlsym",
    r"\b(?:NSClassFromString|NSSelectorFromString|Selector)\s*\(\s*\(?\s*\"_": "private class or selector name",
    r"\bvalue\s*\(\s*forKey\s*:\s*\"_|\bvalueForKey\s*\(\s*\"_": "private key via valueForKey",
    r"\bsetValue\s*\([^\n]*forKey\s*:\s*\"_": "private key via setValue",
    r"\bperformSelector\b": "dynamic selector call",
    r"\bobjc_getClass\s*\(": "runtime class lookup",
    r"\bMobileGestalt\w*|\bMGCopyAnswer\s*\(": "MobileGestalt private API",
    r"\bLSApplicationWorkspace\b": "private LaunchServices class",
    r"\bSBS[A-Z]\w*": "private SpringBoard services",
}


def source_files(root: Path = ROOT) -> list[Path]:
    """Every Swift source under the shipped roots, skipping build folders."""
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


def private_api_hits(text: str) -> list[str]:
    """The reasons for every private-API pattern that the Swift source text matches."""
    return [reason for pattern, reason in PRIVATE_API_PATTERNS.items() if re.search(pattern, text, re.S)]


def violations(root: Path = ROOT) -> dict[str, list[str]]:
    """Map each source file with a private-API hit to the reasons found in it."""
    found: dict[str, list[str]] = {}
    for path in source_files(root):
        text = path.read_text(encoding="utf-8", errors="replace")
        reasons = private_api_hits(text)
        if reasons:
            found[str(path.relative_to(root))] = reasons
    return found


class PrivateApiTests(unittest.TestCase):
    def test_no_shipped_source_reaches_a_private_api(self):
        self.assertEqual(violations(), {})

    def test_scan_covers_the_shipped_sources(self):
        self.assertTrue(any(p.suffix == ".swift" for p in source_files()), "no Swift sources found")

    def test_checker_flags_each_pattern_it_knows(self):
        # Self-test: each kind of private-API reference must be caught.
        self.assertIn("runtime symbol lookup with dlsym", private_api_hits('let f = dlsym(h, "x")'))
        self.assertIn(
            "private class or selector name",
            private_api_hits('let c = NSClassFromString("_UIPrivate")'),
        )
        self.assertIn(
            "private class or selector name",
            private_api_hits('let s = Selector(("_dismiss"))'),
        )
        self.assertIn(
            "private key via valueForKey",
            private_api_hits('let v = obj.value(forKey: "_internal")'),
        )
        self.assertIn("private LaunchServices class", private_api_hits("let w = LSApplicationWorkspace.default"))
        self.assertIn("private SpringBoard services", private_api_hits("SBSCopyFrontmostApplicationDisplayIdentifier()"))

    def test_checker_accepts_public_api(self):
        public = (
            'let c = NSClassFromString("UIViewController")\n'
            'let s = #selector(viewDidLoad)\n'
            'let v = obj.value(forKey: "title")\n'
            'let url = URL(string: "https://example.com")\n'
        )
        self.assertEqual(private_api_hits(public), [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
