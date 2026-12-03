"""Guards the Amplitude pin in the InfinitumKit Swift package (standing rule: Amplitude-Swift 1.20.0).

Package.swift pins the SDK with `exact: "1.20.0"`. Package.resolved is the lockfile that records
the exact revision SwiftPM resolved for that pin. The two must agree, or a fresh resolve could pull
a different SDK than the one the apps were reviewed against.

Stdlib only. Run from the repo root:
    python3 scripts/test_package_pins.py
"""

import json
import re
import unittest
from pathlib import Path
from typing import Optional

ROOT = Path(__file__).resolve().parent.parent
PACKAGE_SWIFT = ROOT / "Packages" / "InfinitumKit" / "Package.swift"
PACKAGE_RESOLVED = ROOT / "Packages" / "InfinitumKit" / "Package.resolved"

AMPLITUDE_URL = "https://github.com/amplitude/Amplitude-Swift.git"
AMPLITUDE_VERSION = "1.20.0"


def declared_amplitude_pin(swift_source: str) -> Optional[str]:
    """Return the `exact:` version of the Amplitude-Swift dependency in Package.swift."""
    match = re.search(
        r'\.package\(\s*url:\s*"' + re.escape(AMPLITUDE_URL) + r'"\s*,\s*exact:\s*"([^"]+)"\s*\)',
        swift_source,
    )
    return match.group(1) if match else None


def resolved_amplitude_pin(resolved_text: str) -> Optional[dict]:
    """Return the Amplitude-Swift pin from Package.resolved, or None if absent."""
    data = json.loads(resolved_text)
    for pin in data.get("pins", []):
        if pin.get("location") == AMPLITUDE_URL:
            return pin
    return None


class PackagePinTests(unittest.TestCase):
    def test_package_swift_pins_amplitude_exactly(self):
        source = PACKAGE_SWIFT.read_text(encoding="utf-8")
        self.assertEqual(declared_amplitude_pin(source), AMPLITUDE_VERSION)

    def test_package_resolved_records_the_same_amplitude_version(self):
        pin = resolved_amplitude_pin(PACKAGE_RESOLVED.read_text(encoding="utf-8"))
        self.assertIsNotNone(pin, "Package.resolved has no Amplitude-Swift pin")
        self.assertEqual(pin["state"]["version"], AMPLITUDE_VERSION)
        # A revision is required so SwiftPM can reproduce the exact commit.
        self.assertRegex(pin["state"]["revision"], r"^[0-9a-f]{40}$")

    def test_checker_flags_a_drifted_pin(self):
        drifted = 'dependencies: [.package(url: "%s", exact: "1.21.0")]' % AMPLITUDE_URL
        self.assertEqual(declared_amplitude_pin(drifted), "1.21.0")
        self.assertNotEqual(declared_amplitude_pin(drifted), AMPLITUDE_VERSION)

    def test_checker_ignores_a_range_pin(self):
        ranged = 'dependencies: [.package(url: "%s", from: "1.20.0")]' % AMPLITUDE_URL
        self.assertIsNone(declared_amplitude_pin(ranged))


if __name__ == "__main__":
    unittest.main()
