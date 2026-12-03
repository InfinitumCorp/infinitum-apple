#!/usr/bin/env python3
"""Checks that the Architect Safari copies match their Chrome sources.

Some Architect files exist twice: once under `Extensions/Architect/Resources/src/` (the Chrome
build, and the source the JS tests load) and once under `Extensions/Architect/safari/` (the
Safari build, which `scripts/port_architect_extension.py` loads first in every page and in the
background). If one copy is edited and the other is not, Safari and Chrome silently run different
code. This guard fails when a pair is not byte-identical.

Stdlib only:
    python3 scripts/test_safari_copies.py
"""
from __future__ import annotations

import filecmp
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ARCHITECT = ROOT / "Extensions" / "Architect"

# File name (relative to each folder) that must exist in both places with identical bytes.
SHARED = ("safari-shim.js", "safari-background.js", "safari.css")
CHROME_DIR = ARCHITECT / "Resources" / "src"
SAFARI_DIR = ARCHITECT / "safari"


def mismatched(chrome_dir: Path, safari_dir: Path, names=SHARED) -> list[str]:
    """Names whose copies are missing from either folder or differ in bytes."""
    bad = []
    for name in names:
        a, b = chrome_dir / name, safari_dir / name
        if not a.is_file() or not b.is_file():
            bad.append(name)
        elif not filecmp.cmp(a, b, shallow=False):
            bad.append(name)
    return bad


class SafariCopyTests(unittest.TestCase):
    def test_shared_safari_files_match_chrome_sources(self):
        self.assertEqual(mismatched(CHROME_DIR, SAFARI_DIR), [],
                         "edit both copies of each file so Chrome and Safari run the same code")

    def test_every_shared_file_is_listed_in_both_folders(self):
        for name in SHARED:
            self.assertTrue((CHROME_DIR / name).is_file(), f"missing Chrome copy: {name}")
            self.assertTrue((SAFARI_DIR / name).is_file(), f"missing Safari copy: {name}")

    def test_a_differing_copy_is_reported(self):
        with tempfile.TemporaryDirectory() as tmp:
            a = Path(tmp, "a")
            b = Path(tmp, "b")
            a.mkdir()
            b.mkdir()
            (a / "x.js").write_text("one\n", encoding="utf-8")
            (b / "x.js").write_text("two\n", encoding="utf-8")
            self.assertEqual(mismatched(a, b, ("x.js",)), ["x.js"])

    def test_a_missing_copy_is_reported(self):
        with tempfile.TemporaryDirectory() as tmp:
            a = Path(tmp, "a")
            b = Path(tmp, "b")
            a.mkdir()
            b.mkdir()
            (a / "x.js").write_text("same\n", encoding="utf-8")
            self.assertEqual(mismatched(a, b, ("x.js",)), ["x.js"])

    def test_identical_copies_pass(self):
        with tempfile.TemporaryDirectory() as tmp:
            a = Path(tmp, "a")
            b = Path(tmp, "b")
            a.mkdir()
            b.mkdir()
            (a / "x.js").write_text("same\n", encoding="utf-8")
            (b / "x.js").write_text("same\n", encoding="utf-8")
            self.assertEqual(mismatched(a, b, ("x.js",)), [])


if __name__ == "__main__":
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(SafariCopyTests)
    result = unittest.TextTestRunner(verbosity=1).run(suite)
    sys.exit(0 if result.wasSuccessful() else 1)
