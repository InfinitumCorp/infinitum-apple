#!/usr/bin/env python3
"""Guards the app icon sets against the store launch rules (section 4: "App icons in every required size").

Every `Apps/<target>/Assets.xcassets/AppIcon.appiconset` must:
- list a 1024x1024 universal (iOS App Store) image, which App Store Connect requires;
- list all ten macOS sizes (16, 32, 128, 256, 512 points at 1x and 2x) that the .icns needs;
- point every listed `filename` at a PNG that exists;
- have a PNG whose pixel size equals `points x scale` for each entry.

Reads the files with the standard library only (PNG header parsing, no Pillow):
    python3 scripts/test_app_icons.py
"""
from __future__ import annotations

import json
import struct
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APPS_DIR = ROOT / "Apps"

REQUIRED_MAC = {(16, "1x"), (16, "2x"), (32, "1x"), (32, "2x"), (128, "1x"), (128, "2x"),
                (256, "1x"), (256, "2x"), (512, "1x"), (512, "2x")}

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def png_size(path: Path) -> tuple[int, int] | None:
    """Return (width, height) from the IHDR chunk, or None if the file is not a PNG."""
    with path.open("rb") as handle:
        header = handle.read(24)
    if len(header) < 24 or header[:8] != PNG_SIGNATURE or header[12:16] != b"IHDR":
        return None
    return struct.unpack(">II", header[16:24])


def icon_set_problems(iconset: Path) -> list[str]:
    """Return a list of human-readable problems with one AppIcon.appiconset; empty means it passes."""
    contents = iconset / "Contents.json"
    if not contents.is_file():
        return [f"{iconset}: missing Contents.json"]
    try:
        images = json.loads(contents.read_text(encoding="utf-8"))["images"]
    except (ValueError, KeyError) as error:
        return [f"{contents}: cannot read the images list ({error})"]

    problems: list[str] = []
    mac_seen: set[tuple[int, str]] = set()
    has_store_icon = False

    for image in images:
        filename = image.get("filename")
        if not filename:
            # Xcode allows empty slots; a required size with no file is caught below.
            continue
        path = iconset / filename
        if not path.is_file():
            problems.append(f"{contents}: {filename} is listed but the file is missing")
            continue
        actual = png_size(path)
        if actual is None:
            problems.append(f"{path}: not a PNG file")
            continue

        size_text = image.get("size", "")
        scale_text = image.get("scale", "1x")
        try:
            points = int(size_text.split("x")[0])
            scale = int(scale_text.rstrip("x"))
        except ValueError:
            problems.append(f"{contents}: {filename} has an unreadable size or scale")
            continue

        expected = points * scale
        if actual != (expected, expected):
            problems.append(
                f"{path}: is {actual[0]}x{actual[1]} px but the entry says {size_text} @{scale_text} "
                f"(expected {expected}x{expected})"
            )

        if image.get("idiom") == "universal" and image.get("platform") == "ios" and size_text == "1024x1024":
            has_store_icon = True
        if image.get("idiom") == "mac":
            mac_seen.add((points, scale_text))

    if not has_store_icon:
        problems.append(f"{contents}: no 1024x1024 universal iOS icon for the App Store")
    missing = sorted(REQUIRED_MAC - mac_seen, key=lambda item: (item[0], item[1]))
    if missing:
        problems.append(f"{contents}: missing macOS sizes {missing}")
    return problems


def app_icon_sets() -> list[Path]:
    return sorted(APPS_DIR.glob("*/Assets.xcassets/AppIcon.appiconset"))


class IconSetCheckerTests(unittest.TestCase):
    """Self-tests: the checker must catch each failure, using a throwaway icon set."""

    def setUp(self) -> None:
        import tempfile
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def write_png(self, name: str, width: int, height: int) -> None:
        # Minimal PNG: signature + IHDR chunk. The checker only reads the header.
        ihdr = struct.pack(">II", width, height) + bytes([8, 6, 0, 0, 0])
        chunk = b"IHDR" + ihdr
        data = PNG_SIGNATURE + struct.pack(">I", 13) + chunk + b"\x00\x00\x00\x00"
        (self.root / name).write_bytes(data)

    def write_contents(self, images: list[dict]) -> None:
        (self.root / "Contents.json").write_text(json.dumps({"images": images}), encoding="utf-8")

    def full_set(self) -> list[dict]:
        images = [{"filename": "icon-1024.png", "idiom": "universal", "platform": "ios", "size": "1024x1024"}]
        self.write_png("icon-1024.png", 1024, 1024)
        for points, scale in sorted(REQUIRED_MAC):
            name = f"mac-{points}@{scale}.png"
            px = points * int(scale[0])
            self.write_png(name, px, px)
            images.append({"filename": name, "idiom": "mac", "scale": scale, "size": f"{points}x{points}"})
        return images

    def test_a_complete_set_passes(self) -> None:
        self.write_contents(self.full_set())
        self.assertEqual(icon_set_problems(self.root), [])

    def test_a_wrong_pixel_size_is_caught(self) -> None:
        images = self.full_set()
        self.write_png("mac-16@2x.png", 16, 16)  # should be 32 px at 2x
        self.write_contents(images)
        problems = icon_set_problems(self.root)
        self.assertTrue(any("mac-16@2x.png" in p and "expected 32x32" in p for p in problems), problems)

    def test_a_missing_file_is_caught(self) -> None:
        images = self.full_set()
        (self.root / "mac-512@2x.png").unlink()
        self.write_contents(images)
        problems = icon_set_problems(self.root)
        self.assertTrue(any("mac-512@2x.png is listed but the file is missing" in p for p in problems), problems)

    def test_a_missing_app_store_icon_is_caught(self) -> None:
        images = [i for i in self.full_set() if i.get("filename") != "icon-1024.png"]
        self.write_contents(images)
        problems = icon_set_problems(self.root)
        self.assertTrue(any("no 1024x1024 universal iOS icon" in p for p in problems), problems)

    def test_a_missing_macos_size_is_caught(self) -> None:
        images = [i for i in self.full_set() if not (i.get("size") == "256x256" and i.get("scale") == "2x")]
        self.write_contents(images)
        problems = icon_set_problems(self.root)
        self.assertTrue(any("missing macOS sizes" in p and "(256, '2x')" in p for p in problems), problems)

    def test_a_non_png_file_is_caught(self) -> None:
        images = self.full_set()
        (self.root / "mac-32@1x.png").write_bytes(b"not an image")
        self.write_contents(images)
        problems = icon_set_problems(self.root)
        self.assertTrue(any("not a PNG file" in p for p in problems), problems)


class AppIconSetTests(unittest.TestCase):
    """Every shipped app's icon set passes the store rule."""

    def test_there_is_an_icon_set_per_app(self) -> None:
        sets = app_icon_sets()
        self.assertGreaterEqual(len(sets), 8, f"expected an AppIcon set for each of the 8 apps, found {len(sets)}")

    def test_every_app_icon_set_has_all_required_sizes(self) -> None:
        failures: list[str] = []
        for iconset in app_icon_sets():
            failures.extend(icon_set_problems(iconset))
        self.assertEqual(failures, [], "\n".join(failures))


if __name__ == "__main__":
    unittest.main(verbosity=2)
