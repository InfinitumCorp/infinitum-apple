#!/usr/bin/env python3
"""Checks each app's PrivacyInfo.xcprivacy (written by scripts/generate.py, store rules section 3).

Reads the committed manifests and Product.json with the standard library only:
    python3 scripts/test_privacy_manifest.py
The byte-for-byte check against the generator runs only when Pillow is installed (generate.py imports it).
"""
from __future__ import annotations

import json
import plistlib
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))

# Apple's documented privacy-manifest vocabulary (the subset this repo can use).
KNOWN_DATA_TYPES = {
    "NSPrivacyCollectedDataTypeEmailAddress",
    "NSPrivacyCollectedDataTypeProductInteraction",
    "NSPrivacyCollectedDataTypeDeviceID",
}
KNOWN_PURPOSES = {
    "NSPrivacyCollectedDataTypePurposeAnalytics",
    "NSPrivacyCollectedDataTypePurposeAppFunctionality",
}


def app_dirs() -> list[Path]:
    return sorted(p for p in (ROOT / "Apps").iterdir() if (p / "Product.json").exists())


class PrivacyManifestTests(unittest.TestCase):
    def test_there_are_apps_to_check(self) -> None:
        self.assertGreaterEqual(len(app_dirs()), 8)

    def test_every_app_has_a_manifest_that_parses(self) -> None:
        for app in app_dirs():
            with self.subTest(app=app.name):
                path = app / "PrivacyInfo.xcprivacy"
                self.assertTrue(path.exists(), "missing PrivacyInfo.xcprivacy")
                with path.open("rb") as f:
                    plistlib.load(f)

    def test_no_tracking_and_no_tracking_domains(self) -> None:
        for app in app_dirs():
            with self.subTest(app=app.name), (app / "PrivacyInfo.xcprivacy").open("rb") as f:
                m = plistlib.load(f)
            self.assertIs(m["NSPrivacyTracking"], False)
            self.assertEqual(m["NSPrivacyTrackingDomains"], [])

    def test_cumulus_account_email_is_declared_for_every_app(self) -> None:
        for app in app_dirs():
            with self.subTest(app=app.name), (app / "PrivacyInfo.xcprivacy").open("rb") as f:
                kinds = {c["NSPrivacyCollectedDataType"]: c for c in plistlib.load(f)["NSPrivacyCollectedDataTypes"]}
            self.assertIn("NSPrivacyCollectedDataTypeEmailAddress", kinds)
            self.assertIs(kinds["NSPrivacyCollectedDataTypeEmailAddress"]["NSPrivacyCollectedDataTypeTracking"], False)

    def test_analytics_data_matches_product_analytics_flag(self) -> None:
        for app in app_dirs():
            with self.subTest(app=app.name):
                product = json.loads((app / "Product.json").read_text(encoding="utf-8"))
                with (app / "PrivacyInfo.xcprivacy").open("rb") as f:
                    kinds = {c["NSPrivacyCollectedDataType"] for c in plistlib.load(f)["NSPrivacyCollectedDataTypes"]}
                analytics_kinds = {
                    "NSPrivacyCollectedDataTypeProductInteraction",
                    "NSPrivacyCollectedDataTypeDeviceID",
                }
                if product["analytics"]:
                    self.assertTrue(analytics_kinds <= kinds)
                else:
                    self.assertFalse(analytics_kinds & kinds)

    def test_only_known_vocabulary_is_used(self) -> None:
        for app in app_dirs():
            with self.subTest(app=app.name), (app / "PrivacyInfo.xcprivacy").open("rb") as f:
                m = plistlib.load(f)
            for c in m["NSPrivacyCollectedDataTypes"]:
                self.assertIn(c["NSPrivacyCollectedDataType"], KNOWN_DATA_TYPES)
                self.assertFalse(c["NSPrivacyCollectedDataTypeLinked"] and c["NSPrivacyCollectedDataTypeTracking"])
                self.assertTrue(set(c["NSPrivacyCollectedDataTypePurposes"]) <= KNOWN_PURPOSES)

    def test_files_match_the_generator_when_pillow_is_installed(self) -> None:
        try:
            import generate  # noqa: PLC0415 - imports Pillow at module top
        except ImportError:
            self.skipTest("Pillow not installed; generate.py cannot be imported")
        for p in generate.PRODUCTS:
            with self.subTest(app=p["target"]):
                on_disk = (ROOT / "Apps" / p["target"] / "PrivacyInfo.xcprivacy").read_bytes()
                self.assertEqual(on_disk, generate.privacy_manifest(p))

    def test_safari_extension_has_a_privacy_manifest_wired_into_its_target(self) -> None:
        # The .appex is a bundle in the archive, so it needs its own PrivacyInfo.xcprivacy.
        safari_dirs = sorted(
            p.name for p in (ROOT / "Extensions").iterdir() if (p / "SafariWebExtensionHandler.swift").exists()
        )
        self.assertTrue(safari_dirs, "expected at least one Safari extension")
        project_yml = (ROOT / "project.yml").read_text(encoding="utf-8")
        for name in safari_dirs:
            with self.subTest(extension=name):
                path = ROOT / "Extensions" / name / "PrivacyInfo.xcprivacy"
                self.assertTrue(path.exists(), "missing Safari extension PrivacyInfo.xcprivacy")
                with path.open("rb") as f:
                    m = plistlib.load(f)
                self.assertIs(m["NSPrivacyTracking"], False)
                self.assertEqual(m["NSPrivacyTrackingDomains"], [])
                kinds = {c["NSPrivacyCollectedDataType"] for c in m["NSPrivacyCollectedDataTypes"]}
                self.assertEqual(kinds, {"NSPrivacyCollectedDataTypeEmailAddress"})
                self.assertIn(f"path: Extensions/{name}/PrivacyInfo.xcprivacy", project_yml)

    def test_safari_manifest_matches_the_generator_when_pillow_is_installed(self) -> None:
        try:
            import generate  # noqa: PLC0415 - imports Pillow at module top
        except ImportError:
            self.skipTest("Pillow not installed; generate.py cannot be imported")
        for p in generate.PRODUCTS:
            if not p.get("safari"):
                continue
            with self.subTest(extension=p["safari"]):
                on_disk = (ROOT / "Extensions" / p["safari"] / "PrivacyInfo.xcprivacy").read_bytes()
                self.assertEqual(on_disk, generate.safari_privacy_manifest())


if __name__ == "__main__":
    unittest.main()
