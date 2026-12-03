#!/usr/bin/env python3
"""Guards scripts/generate.py from overwriting real app icon art with the text placeholder.

Products without a Branding/<target>.png (today: Fabric, FirmWallet, Firmament) get a generated
text wordmark. When the icon set already holds PNGs and there is no Branding source, app_icon()
must keep those PNGs and warn, instead of replacing them.

Needs Pillow (generate.py imports it), so the tests skip when Pillow is missing:
    python3 scripts/test_icon_art_kept.py
"""
from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

try:
    import generate  # noqa: PLC0415 - imports Pillow at module top
except ImportError:
    generate = None

PRODUCT = {"target": "Fake", "name": "FAKE™", "mark": "FK"}


@unittest.skipIf(generate is None, "Pillow not installed; generate.py cannot be imported")
class IconArtKeptTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self._saved_root = generate.ROOT
        generate.ROOT = self.root  # no Branding/ folder here unless a test adds one
        self.catalog = self.root / "Apps" / "Fake" / "Assets.xcassets"

    def tearDown(self) -> None:
        generate.ROOT = self._saved_root
        self._tmp.cleanup()

    def _run(self) -> str:
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            generate.app_icon(PRODUCT, self.catalog)
        return err.getvalue()

    def test_existing_art_is_kept_without_a_branding_source(self) -> None:
        icon_dir = self.catalog / "AppIcon.appiconset"
        icon_dir.mkdir(parents=True)
        art = b"\x89PNG-real-art-bytes"
        (icon_dir / "icon-1024.png").write_bytes(art)
        (icon_dir / "mac-16@1x.png").write_bytes(art)

        warning = self._run()

        self.assertEqual((icon_dir / "icon-1024.png").read_bytes(), art)
        self.assertEqual((icon_dir / "mac-16@1x.png").read_bytes(), art)
        self.assertIn("keeping the existing app icon", warning)

    def test_contents_json_still_lists_every_size_when_art_is_kept(self) -> None:
        icon_dir = self.catalog / "AppIcon.appiconset"
        icon_dir.mkdir(parents=True)
        (icon_dir / "icon-1024.png").write_bytes(b"art")

        self._run()

        images = json.loads((icon_dir / "Contents.json").read_text(encoding="utf-8"))["images"]
        self.assertEqual(len(images), 1 + len(generate.MAC_SIZES))
        self.assertEqual(images[0]["filename"], "icon-1024.png")
        self.assertEqual(images[1]["filename"], "mac-16@1x.png")

    def test_placeholder_is_written_when_no_art_exists_yet(self) -> None:
        warning = self._run()

        icon_dir = self.catalog / "AppIcon.appiconset"
        self.assertTrue((icon_dir / "icon-1024.png").exists())
        self.assertIn("writing a text placeholder icon", warning)

    def test_branding_source_overwrites_existing_art(self) -> None:
        from PIL import Image  # noqa: PLC0415 - Pillow is present when the class runs

        (self.root / "Branding").mkdir()
        Image.new("RGBA", (512, 512), (200, 30, 30, 255)).save(self.root / "Branding" / "Fake.png")
        icon_dir = self.catalog / "AppIcon.appiconset"
        icon_dir.mkdir(parents=True)
        (icon_dir / "icon-1024.png").write_bytes(b"stale")

        warning = self._run()

        self.assertNotEqual((icon_dir / "icon-1024.png").read_bytes(), b"stale")
        self.assertEqual(warning, "")
        with Image.open(icon_dir / "icon-1024.png") as written:
            self.assertEqual(written.size, (1024, 1024))


if __name__ == "__main__":
    unittest.main()
