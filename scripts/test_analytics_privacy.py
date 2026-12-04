#!/usr/bin/env python3
"""Guards the Amplitude privacy rules from the brief (commercial apps only).

The brief says: page views and sessions only, US region, and these OFF: autocapture beyond
sessions, session replay, remote config, diagnostics, IP, city, DMA, lat-lng, advertising IDs.
Amplitude-Swift 1.20.0 has no switch for lat-lng. The advertising id is off through the SDK's
COPPA control switch (`enableCoppaControl: true` in ProductAnalytics.swift), and lat-lng stays off
by never being read. This guard keeps it that way:

- no Swift source under Packages/ or Apps/ touches advertising IDs, ATT, location, or a user/device
  identity that Amplitude could link to a person;
- ProductAnalytics.swift keeps every switch that does exist in the SDK on its private setting;
- no Amplitude API key is written into source or project.yml (it comes from the build setting).

Stdlib only. Run from the repo root:
    python3 scripts/test_analytics_privacy.py
"""

from __future__ import annotations

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SWIFT_ROOTS = [ROOT / "Packages", ROOT / "Apps"]
ANALYTICS_SOURCE = ROOT / "Packages" / "InfinitumKit" / "Sources" / "InfinitumKit" / "ProductAnalytics.swift"
PROJECT_YML = ROOT / "project.yml"

# APIs that would read an advertising ID, the ATT status, a location, or link a user or device id.
FORBIDDEN_SWIFT = [
    "ASIdentifierManager",
    "AdSupport",
    "AppTrackingTransparency",
    "ATTrackingManager",
    "advertisingIdentifier",
    "CoreLocation",
    "CLLocationManager",
    "CLLocation",
    "IDFA",
    "idfa:",
    "setUserId",
    "setDeviceId",
    "identify(",
    # Amplitude's lat-lng event fields. The brief keeps lat-lng off, and the SDK only sends it when a caller passes it.
    "locationLat",
    "locationLng",
]

# Switches that exist in Amplitude-Swift 1.20.0 and must stay in their private (off) position.
REQUIRED_SWIFT = [
    "serverZone: .US",
    "autocapture: .sessions",
    "enableAutoCaptureRemoteConfig: false",
    "enableDiagnostics: false",
    ".disableTrackIpAddress()",
    ".disableTrackCity()",
    ".disableTrackDMA()",
    ".disableTrackCarrier()",
    ".disableTrackIDFV()",
]

# An Amplitude public key is 32 hex characters. None may appear as a literal.
KEY_LITERAL = re.compile(r'"[0-9a-fA-F]{32}"')


def swift_files() -> list[Path]:
    files: list[Path] = []
    for root in SWIFT_ROOTS:
        files.extend(p for p in root.rglob("*.swift") if ".build" not in p.parts)
    return sorted(files)


def forbidden_hits(source: str) -> list[str]:
    return [token for token in FORBIDDEN_SWIFT if token in source]


def missing_switches(source: str) -> list[str]:
    return [switch for switch in REQUIRED_SWIFT if switch not in source]


def key_literals(source: str) -> list[str]:
    return KEY_LITERAL.findall(source)


class AnalyticsPrivacyTests(unittest.TestCase):
    def test_the_scan_sees_the_swift_sources(self) -> None:
        # Guards against the walk silently finding nothing.
        self.assertGreaterEqual(len(swift_files()), 20)
        self.assertTrue(ANALYTICS_SOURCE.is_file())

    def test_no_swift_source_reads_ad_ids_location_or_user_identity(self) -> None:
        offenders = {}
        for path in swift_files():
            hits = forbidden_hits(path.read_text(encoding="utf-8"))
            if hits:
                offenders[str(path.relative_to(ROOT))] = hits
        self.assertEqual(offenders, {}, "remove the ad-ID, location or identity API from app code")

    def test_analytics_keeps_the_sdk_switches_off(self) -> None:
        source = ANALYTICS_SOURCE.read_text(encoding="utf-8")
        self.assertEqual(missing_switches(source), [], "a privacy switch was removed from ProductAnalytics")

    def test_no_amplitude_key_is_written_into_source(self) -> None:
        offenders = {}
        for path in swift_files():
            literals = key_literals(path.read_text(encoding="utf-8"))
            if literals:
                offenders[str(path.relative_to(ROOT))] = literals
        self.assertEqual(offenders, {}, "Amplitude keys come from the build setting, never from source")

    def test_project_yml_leaves_the_key_empty(self) -> None:
        text = PROJECT_YML.read_text(encoding="utf-8")
        match = re.search(r'^\s*AMPLITUDE_API_KEY:\s*"([^"]*)"', text, re.MULTILINE)
        self.assertIsNotNone(match, "project.yml must declare AMPLITUDE_API_KEY")
        self.assertEqual(match.group(1), "", "the committed default must be empty (analytics off)")

    def test_veil_targets_get_no_amplitude_key(self) -> None:
        # Brief: "HRVST and VEIL get no Amplitude". The key must not reach their Info.plist.
        text = PROJECT_YML.read_text(encoding="utf-8")
        for target in ("Veil", "VeilVPN"):
            block = re.search(rf"^  {target}:\n(.*?)(?=^  \S|\Z)", text, re.MULTILINE | re.DOTALL)
            self.assertIsNotNone(block, f"project.yml must declare target {target}")
            self.assertNotIn("AmplitudeAPIKey", block.group(1), f"{target} must not get an Amplitude key")

    def test_commercial_targets_keep_the_key(self) -> None:
        text = PROJECT_YML.read_text(encoding="utf-8")
        for target in ("Scalvs", "Metatron", "Architect", "Fabric", "FirmWallet", "Firmament"):
            block = re.search(rf"^  {target}:\n(.*?)(?=^  \S|\Z)", text, re.MULTILINE | re.DOTALL)
            self.assertIsNotNone(block, f"project.yml must declare target {target}")
            self.assertIn("AmplitudeAPIKey: $(AMPLITUDE_API_KEY)", block.group(1), f"{target} lost its key")

    def test_checker_flags_a_bad_source(self) -> None:
        bad = 'import AdSupport\nlet id = ASIdentifierManager.shared().advertisingIdentifier\n'
        self.assertIn("AdSupport", forbidden_hits(bad))
        self.assertIn("advertisingIdentifier", forbidden_hits(bad))

    def test_checker_flags_a_lat_lng_field(self) -> None:
        bad = "amplitude.track(eventType: \"x\", eventOptions: EventOptions(locationLat: 1.0, locationLng: 2.0))"
        self.assertIn("locationLat", forbidden_hits(bad))
        self.assertIn("locationLng", forbidden_hits(bad))

    def test_checker_flags_a_removed_switch(self) -> None:
        self.assertIn(".disableTrackCity()", missing_switches("Configuration(serverZone: .US)"))

    def test_checker_flags_a_hard_coded_key(self) -> None:
        self.assertEqual(key_literals('let k = "0123456789abcdef0123456789abcdef"'),
                         ['"0123456789abcdef0123456789abcdef"'])
        self.assertEqual(key_literals('let k = "not-a-key"'), [])


if __name__ == "__main__":
    unittest.main()
