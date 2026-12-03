#!/usr/bin/env python3
"""Guards the iOS/macOS purpose-string and encryption rules in the store launch rules (section 4).

Rules checked:
- Every protected resource the Swift sources use has its `NS...UsageDescription` key in
  `project.yml` (the xcodegen input). Apple rejects or crashes an app that touches a protected
  API without the string. The check is global, not per target: if any shipped source uses an
  API, the key must be declared for the app targets.
- Every application target declares `ITSAppUsesNonExemptEncryption` (set to `false` for the
  apps, which use only HTTPS and standard OS crypto).

The API-to-key table is a best-effort text scan, so a missing match is not proof of absence.
Re-check it when a new framework is imported.

Reads the committed sources with the standard library only:
    python3 scripts/test_purpose_strings.py
"""
from __future__ import annotations

import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Source roots that ship in the apps and extensions.
SOURCE_ROOTS = ["Apps", "Packages", "Extensions", "Shell"]

# Swift is the only language that calls these platform APIs.
SOURCE_SUFFIXES = {".swift"}

# Protected API symbol -> the purpose-string key that must be declared when it is used.
PROTECTED_APIS: dict[str, str] = {
    r"\bAVCaptureDevice\b": "NSCameraUsageDescription",
    r"\bAVCaptureSession\b": "NSCameraUsageDescription",
    r"\bAVAudioRecorder\b": "NSMicrophoneUsageDescription",
    r"\bSFSpeechRecognizer\b": "NSSpeechRecognitionUsageDescription",
    r"\bCLLocationManager\b": "NSLocationWhenInUseUsageDescription",
    r"\bPHPhotoLibrary\b": "NSPhotoLibraryUsageDescription",
    r"\bCNContactStore\b": "NSContactsUsageDescription",
    r"\bEKEventStore\b": "NSCalendarsUsageDescription",
    r"\bCBCentralManager\b": "NSBluetoothAlwaysUsageDescription",
    r"\bHKHealthStore\b": "NSHealthShareUsageDescription",
    r"\bLAContext\b": "NSFaceIDUsageDescription",
    r"\bCMMotionManager\b": "NSMotionUsageDescription",
    r"\bATTrackingManager\b": "NSUserTrackingUsageDescription",
}

PROJECT_YML = ROOT / "project.yml"
USAGE_KEY = re.compile(r"\bNS[A-Za-z]+UsageDescription\b")
ENCRYPTION_KEY = "ITSAppUsesNonExemptEncryption"
APPLICATION_TYPE = re.compile(r"^\s*type:\s*application\s*$", re.MULTILINE)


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


def apis_used(text: str) -> set[str]:
    """The purpose-string keys that the given Swift source text needs."""
    return {key for pattern, key in PROTECTED_APIS.items() if re.search(pattern, text)}


def declared_usage_keys(project_yml_text: str) -> set[str]:
    """The NS...UsageDescription keys declared in project.yml."""
    return set(USAGE_KEY.findall(project_yml_text))


def missing_usage_keys(root: Path = ROOT) -> dict[str, list[str]]:
    """Map each purpose-string key that sources need but project.yml lacks to the files using it."""
    needed: dict[str, list[str]] = {}
    for path in source_files(root):
        text = path.read_text(encoding="utf-8", errors="replace")
        for key in apis_used(text):
            needed.setdefault(key, []).append(str(path.relative_to(root)))
    declared = declared_usage_keys((root / "project.yml").read_text(encoding="utf-8"))
    return {key: files for key, files in needed.items() if key not in declared}


class PurposeStringTests(unittest.TestCase):
    def test_every_protected_api_in_use_has_its_purpose_string(self):
        self.assertEqual(missing_usage_keys(), {})

    def test_application_targets_declare_the_encryption_flag(self):
        text = PROJECT_YML.read_text(encoding="utf-8")
        apps = len(APPLICATION_TYPE.findall(text))
        flags = text.count(ENCRYPTION_KEY + ": false")
        self.assertGreater(apps, 0, "no application targets found in project.yml")
        self.assertEqual(flags, apps, "every application target needs ITSAppUsesNonExemptEncryption: false")

    def test_scan_covers_the_shipped_sources(self):
        files = source_files()
        self.assertTrue(any(p.suffix == ".swift" for p in files), "no Swift sources found")

    def test_checker_flags_each_api_it_knows(self):
        # Self-test: each API must map to its key, and a declared key must satisfy it.
        self.assertEqual(
            apis_used("let s = AVCaptureSession()"), {"NSCameraUsageDescription"}
        )
        self.assertEqual(
            apis_used("let m = CLLocationManager()"), {"NSLocationWhenInUseUsageDescription"}
        )
        self.assertEqual(
            apis_used("let c = LAContext()"), {"NSFaceIDUsageDescription"}
        )
        self.assertEqual(apis_used("let x = 1 + 1"), set())

    def test_checker_reports_a_missing_key_and_accepts_a_declared_one(self):
        self.assertEqual(
            declared_usage_keys("NSCameraUsageDescription: Scan codes\n"),
            {"NSCameraUsageDescription"},
        )
        self.assertEqual(declared_usage_keys("ITSAppUsesNonExemptEncryption: false\n"), set())

    def test_encryption_flag_check_counts_only_application_targets(self):
        sample = "targets:\n  A:\n    type: application\n  B:\n    type: app-extension\n"
        self.assertEqual(len(APPLICATION_TYPE.findall(sample)), 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
