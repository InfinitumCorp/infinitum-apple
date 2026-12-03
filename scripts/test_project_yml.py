#!/usr/bin/env python3
"""Checks project.yml (written by scripts/generate.py) for the macOS runpath fix.

Each product app embeds AmplitudeCore.framework in Contents/Frameworks. The iOS layout is
@executable_path/Frameworks; a macOS .app needs @executable_path/../Frameworks, or the app
crashes at launch with "Library not loaded: @rpath/AmplitudeCore.framework".

Reads project.yml as text, so it needs no Pillow and no Xcode:  python3 scripts/test_project_yml.py
"""
from __future__ import annotations

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
IOS_RUNPATH = 'LD_RUNPATH_SEARCH_PATHS: "$(inherited) @executable_path/Frameworks"'
MACOS_RUNPATH = '"LD_RUNPATH_SEARCH_PATHS[sdk=macosx*]": "$(inherited) @executable_path/../Frameworks"'


def target_blocks(text: str) -> list[tuple[str, str]]:
    """(name, body) for each entry under the top-level `targets:` key."""
    body = text.split("\ntargets:\n", 1)[1]
    parts = re.split(r"^  (\w+):\n", body, flags=re.M)
    return list(zip(parts[1::2], parts[2::2]))


class MacRunpathTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.text = (ROOT / "project.yml").read_text(encoding="utf-8")
        cls.apps = [(n, b) for n, b in target_blocks(cls.text) if "    type: application\n" in b]

    def test_there_are_app_targets_to_check(self) -> None:
        self.assertGreaterEqual(len(self.apps), 8)

    def test_every_app_target_sets_both_runpaths(self) -> None:
        for name, block in self.apps:
            with self.subTest(target=name):
                self.assertIn(IOS_RUNPATH, block)
                self.assertIn(MACOS_RUNPATH, block)

    def test_safari_extensions_do_not_get_the_app_runpath(self) -> None:
        for name, block in target_blocks(self.text):
            if "    type: app-extension\n" in block:
                with self.subTest(target=name):
                    self.assertNotIn("LD_RUNPATH_SEARCH_PATHS", block)


class DevelopmentTeamTests(unittest.TestCase):
    """The Apple Developer team is set once, in the base settings, for every target."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.text = (ROOT / "project.yml").read_text(encoding="utf-8")

    def test_base_settings_set_the_team(self) -> None:
        base = self.text.split("\ntargets:\n", 1)[0]
        self.assertIn('    DEVELOPMENT_TEAM: "WBD4HHG5RP"\n', base)

    def test_no_target_overrides_the_team(self) -> None:
        for name, block in target_blocks(self.text):
            with self.subTest(target=name):
                self.assertNotIn("DEVELOPMENT_TEAM", block)

    def test_every_target_is_covered_by_base(self) -> None:
        # Targets inherit base settings only if they do not set CODE_SIGN_STYLE to something else.
        for name, block in target_blocks(self.text):
            with self.subTest(target=name):
                self.assertNotIn("CODE_SIGN_STYLE", block)


class SupportedPlatformsTests(unittest.TestCase):
    """xcodegen 2.49 writes SUPPORTED_PLATFORMS = "" for supportedDestinations, and Xcode then
    rejects every iOS Simulator destination. generate.py pins the value on every app and extension."""

    PINNED = 'SUPPORTED_PLATFORMS: "iphoneos iphonesimulator macosx"'

    @classmethod
    def setUpClass(cls) -> None:
        cls.text = (ROOT / "project.yml").read_text(encoding="utf-8")
        cls.blocks = [
            (n, b) for n, b in target_blocks(cls.text) if "    type: application\n" in b or "    type: app-extension\n" in b
        ]

    def test_there_are_app_and_extension_targets_to_check(self) -> None:
        self.assertGreaterEqual(len(self.blocks), 9)  # 8 apps plus the Safari extension of Architect

    def test_every_app_and_extension_pins_the_three_platforms(self) -> None:
        for name, block in self.blocks:
            with self.subTest(target=name):
                self.assertIn(self.PINNED, block)

    def test_no_target_leaves_supported_platforms_empty(self) -> None:
        self.assertNotIn('SUPPORTED_PLATFORMS: ""', self.text)


if __name__ == "__main__":
    unittest.main()
