#!/usr/bin/env python3
"""Checks the connect-src of every extension manifest CSP against the allowed origins.

Brief rule: the only hosts a CSP may add to connect-src are the Cumulus ID and product hosts
this repo already uses, plus the two Amplitude API hosts. Nothing else, and no wildcard.

Reads the committed manifest.json files with the standard library only:
    python3 scripts/test_csp.py
"""
from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Origins a connect-src may name. The Amplitude pair is allowed by the brief; the others are
# the hosts the Architect extension already talks to (rchtch.app and the Cumulus ID issuer).
ALLOWED_CONNECT_SRC = {
    "https://rchtch.app",
    "https://id.cumuluscloud.app",
    "https://api2.amplitude.com",
    "https://api.amplitude.com",
}


def connect_src(policy: str) -> list[str]:
    """Return the sources of the connect-src directive, or [] when the policy has none."""
    for directive in policy.split(";"):
        parts = directive.split()
        if parts and parts[0].lower() == "connect-src":
            return parts[1:]
    return []


def disallowed(policy: str) -> list[str]:
    """Sources in a policy's connect-src that are not on the allowlist."""
    return [s for s in connect_src(policy) if s not in ALLOWED_CONNECT_SRC]


def manifest_policies(root: Path = ROOT) -> dict[str, str]:
    """Map each extension manifest (repo-relative path) to its extension_pages CSP."""
    found: dict[str, str] = {}
    for path in sorted((root / "Extensions").rglob("manifest.json")):
        data = json.loads(path.read_text(encoding="utf-8"))
        csp = data.get("content_security_policy")
        if isinstance(csp, dict):
            found[str(path.relative_to(root))] = csp.get("extension_pages", "")
        elif isinstance(csp, str):
            found[str(path.relative_to(root))] = csp
    return found


class ConnectSrcAllowlistTests(unittest.TestCase):
    def test_checker_flags_a_host_outside_the_allowlist(self):
        self.assertEqual(
            disallowed("connect-src https://rchtch.app https://tracker.example"),
            ["https://tracker.example"],
        )

    def test_checker_flags_a_wildcard(self):
        self.assertEqual(disallowed("connect-src *"), ["*"])

    def test_amplitude_hosts_are_allowed(self):
        policy = (
            "connect-src https://rchtch.app https://api2.amplitude.com https://api.amplitude.com"
        )
        self.assertEqual(disallowed(policy), [])

    def test_policy_without_connect_src_has_nothing_to_check(self):
        self.assertEqual(connect_src("script-src 'self'; object-src 'none'"), [])

    def test_every_extension_manifest_connect_src_is_allowed(self):
        policies = manifest_policies()
        self.assertTrue(policies, "no extension manifest with a content_security_policy was found")
        for name, policy in policies.items():
            with self.subTest(manifest=name):
                self.assertEqual(disallowed(policy), [], f"{name} connect-src has a host outside the allowlist")


if __name__ == "__main__":
    unittest.main(verbosity=2)
