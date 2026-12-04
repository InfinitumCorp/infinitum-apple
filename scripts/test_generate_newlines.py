#!/usr/bin/env python3
"""Guards the generator's line endings and drift (scripts/generate.py).

Committed generated files are LF. On Windows, plain text-mode writes produce CRLF, so every
regenerated file looked modified. write_text() writes bytes, and these tests keep it that way.
The drift test also checks that the committed project.yml is exactly what the generator writes.

Needs Pillow (generate.py imports it):  python3 scripts/test_generate_newlines.py
"""
from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS))

import generate  # noqa: E402

ROOT = generate.ROOT


class GeneratorNewlineTests(unittest.TestCase):
    def test_write_text_keeps_lf_on_every_platform(self) -> None:
        with tempfile.TemporaryDirectory(prefix="gen-newline-") as tmp:
            path = Path(tmp) / "nested" / "file.txt"
            generate.write_text(path, "one\ntwo\n")
            self.assertEqual(path.read_bytes(), b"one\ntwo\n")

    def test_write_json_writes_lf_and_trailing_newline(self) -> None:
        with tempfile.TemporaryDirectory(prefix="gen-newline-") as tmp:
            path = Path(tmp) / "Product.json"
            generate.write_json(path, {"a": 1})
            data = path.read_bytes()
            self.assertNotIn(b"\r", data)
            self.assertTrue(data.endswith(b"}\n"))

    def test_committed_project_yml_matches_the_generator(self) -> None:
        committed = (ROOT / "project.yml").read_bytes()
        self.assertNotIn(b"\r\n", committed)
        self.assertEqual(committed.decode("utf-8"), generate.project_yml())


if __name__ == "__main__":
    unittest.main()
