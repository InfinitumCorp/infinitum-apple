"""Guards the Shortcuts intent's availability against the APIs it uses.

OpenURLIntent and OpensIntent are iOS 18 / macOS 15 APIs. CI broke twice when the intent was
annotated iOS 17 / macOS 15 (the iOS build failed with "only available in iOS 18.0 or newer").
This test fails if the intent that returns OpensIntent is annotated lower than iOS 18 / macOS 15.
"""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "Packages/InfinitumKit/Sources/InfinitumKit/ProductShortcut.swift"


def annotation_above(text: str, declaration: str) -> str:
    idx = text.index(declaration)
    before = text[:idx].rstrip().splitlines()
    for line in reversed(before):
        if line.strip().startswith("@available"):
            return line.strip()
    return ""


class ShortcutAvailabilityTests(unittest.TestCase):
    def setUp(self) -> None:
        self.text = SOURCE.read_text(encoding="utf-8")

    def test_the_intent_uses_opens_intent_only_at_ios18_macos15(self) -> None:
        self.assertIn("OpenURLIntent", self.text)
        self.assertIn("OpensIntent", self.text)
        for decl in ("public struct OpenProductIntent", "public struct OpenPrivacyPolicyIntent", "public enum OpenProductError"):
            ann = annotation_above(self.text, decl)
            self.assertIn("iOS 18.0", ann, f"{decl} must be annotated iOS 18.0 (got {ann!r})")
            self.assertIn("macOS 15.0", ann, f"{decl} must be annotated macOS 15.0 (got {ann!r})")

    def test_no_intent_annotation_is_below_the_api_floor(self) -> None:
        self.assertNotRegex(self.text, r"@available\(iOS 17\.0, macOS 15\.0")

    def test_the_pure_shortcut_logic_stays_unconditional(self) -> None:
        # ProductShortcut.title/openURL must compile for the package's iOS 17 / macOS 14 floor.
        self.assertIsNotNone(re.search(r"public enum ProductShortcut", self.text))
        self.assertIsNone(re.search(r"@available[^\n]*\n\s*public enum ProductShortcut", self.text))


if __name__ == "__main__":
    unittest.main()
