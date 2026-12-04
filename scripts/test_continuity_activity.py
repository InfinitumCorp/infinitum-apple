#!/usr/bin/env python3
"""Guards Handoff continuity: every product app declares its NSUserActivity type.

Packages/InfinitumKit Continuity.swift advertises `app.infinitum.<id>.browse`. iOS and macOS only
allow an activity type that Info.plist declares (NSUserActivityTypes), and scripts/generate.py
writes that key into project.yml. This test checks project.yml against the PRODUCTS table.

Reads text only, no Pillow:  python3 scripts/test_continuity_activity.py
"""
from __future__ import annotations

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def product_ids() -> list[str]:
    text = (ROOT / "scripts" / "generate.py").read_text(encoding="utf-8")
    return re.findall(r'\bid="([a-z0-9-]+)"', text.split("PRODUCTS = [", 1)[1].split("\n]\n", 1)[0])


class ContinuityActivityTests(unittest.TestCase):
    def test_every_product_declares_its_activity_type(self) -> None:
        text = (ROOT / "project.yml").read_text(encoding="utf-8")
        ids = product_ids()
        self.assertGreaterEqual(len(ids), 8)
        for pid in ids:
            with self.subTest(product=pid):
                self.assertIn(f'NSUserActivityTypes: ["app.infinitum.{pid}.browse"]', text)

    def test_declared_types_match_the_products_exactly(self) -> None:
        text = (ROOT / "project.yml").read_text(encoding="utf-8")
        declared = re.findall(r'NSUserActivityTypes: \["([^"]+)"\]', text)
        self.assertEqual(sorted(declared), sorted(f"app.infinitum.{pid}.browse" for pid in product_ids()))

    def test_swift_policy_uses_the_same_type_pattern(self) -> None:
        swift = (ROOT / "Packages/InfinitumKit/Sources/InfinitumKit/Continuity.swift").read_text(encoding="utf-8")
        self.assertIn('"app.infinitum.\(product.id).browse"', swift)


if __name__ == "__main__":
    unittest.main()
