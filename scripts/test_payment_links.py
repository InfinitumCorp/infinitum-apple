#!/usr/bin/env python3
"""Guards the "no external payment links" rule in the store launch rules (section 4).

Apple rejects an iOS or iPadOS app that sends people to an outside checkout for digital goods
(guideline 3.1.1). Physical goods and services are fine, so this check does not ban payment:
it fails when a shipped Swift source contains a link to a known outside payment or checkout
host, so the change is reviewed against the rule before it ships.

It is a best-effort text scan. A payment flow that uses no known host is not caught. Re-check
it when a new purchase flow is added.

Reads the committed sources with the standard library only:
    python3 scripts/test_payment_links.py
"""
from __future__ import annotations

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Source roots that ship in the iOS, iPadOS and macOS apps (same set as the other store guards).
SOURCE_ROOTS = ["Apps", "Packages", "Extensions", "Shell"]
SOURCE_SUFFIXES = {".swift"}

# Known outside payment and checkout hosts. Matched case-insensitively against the source text.
PAYMENT_HOST_PATTERN = re.compile(
    r"(?i)\b(?:"
    r"checkout\.stripe\.com|buy\.stripe\.com|js\.stripe\.com|"
    r"paypal\.com|paypal\.me|"
    r"gumroad\.com|lemonsqueezy\.com|paddle\.com|"
    r"payssion\.com|2checkout\.com|fastspring\.com"
    r")\b"
)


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


def payment_hits(text: str) -> list[str]:
    """Every outside payment host the Swift source text links to, in order, without repeats."""
    seen: list[str] = []
    for match in PAYMENT_HOST_PATTERN.finditer(text):
        host = match.group(0).lower()
        if host not in seen:
            seen.append(host)
    return seen


def violations(root: Path = ROOT) -> dict[str, list[str]]:
    """Map each shipped source file with an outside payment link to the hosts it names."""
    found: dict[str, list[str]] = {}
    for path in source_files(root):
        text = path.read_text(encoding="utf-8", errors="replace")
        hosts = payment_hits(text)
        if hosts:
            found[str(path.relative_to(root))] = hosts
    return found


class PaymentLinkTests(unittest.TestCase):
    def test_no_shipped_source_links_to_an_outside_payment_page(self):
        self.assertEqual(violations(), {})

    def test_scan_covers_the_shipped_sources(self):
        self.assertTrue(any(p.suffix == ".swift" for p in source_files()), "no Swift sources found")

    def test_checker_flags_outside_checkout_links(self):
        # Self-test: an outside checkout link must be caught.
        self.assertEqual(
            payment_hits('let u = URL(string: "https://checkout.stripe.com/pay/abc")!'),
            ["checkout.stripe.com"],
        )
        self.assertIn("paypal.com", payment_hits('open("https://www.paypal.com/checkout")'))

    def test_checker_accepts_ordinary_links(self):
        ordinary = (
            'let home = URL(string: "https://infinitum.app/pricing")!\n'
            'let account = URL(string: "https://id.cumuluscloud.app/account")!\n'
        )
        self.assertEqual(payment_hits(ordinary), [])

    def test_checker_reports_each_host_once(self):
        text = 'a = "https://paypal.com/x"; b = "https://PayPal.com/y"; c = "https://paypal.com/z"'
        self.assertEqual(payment_hits(text), ["paypal.com"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
