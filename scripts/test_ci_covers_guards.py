#!/usr/bin/env python3
"""Every guard and Architect JS test in the repo must run in CI (.github/workflows/apple.yml).

The workflow names each Python guard and each Architect JS test by hand. A guard that is added
but never listed there passes silently forever, and a listed guard that is renamed or deleted
turns its CI step into a crash. This test fails on either drift. It reads the files with the
standard library only:
    python3 scripts/test_ci_covers_guards.py
"""
from __future__ import annotations

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WORKFLOW = ROOT / ".github" / "workflows" / "apple.yml"
JS_TESTS_DIR = ROOT / "Extensions" / "Architect" / "tests"

PY_CI_PATTERN = re.compile(r"python3 (scripts/test_[\w]+\.py)")
JS_CI_PATTERN = re.compile(r"(Extensions/Architect/tests/[\w.-]+\.test\.mjs)")


def python_guards_on_disk() -> set[str]:
    return {f"scripts/{p.name}" for p in (ROOT / "scripts").glob("test_*.py")}


def python_guards_in_ci(workflow_text: str) -> set[str]:
    return set(PY_CI_PATTERN.findall(workflow_text))


def js_tests_on_disk() -> set[str]:
    return {f"Extensions/Architect/tests/{p.name}" for p in JS_TESTS_DIR.glob("*.test.mjs")}


def js_tests_in_ci(workflow_text: str) -> set[str]:
    return set(JS_CI_PATTERN.findall(workflow_text))


class CiCoversGuardsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.workflow = WORKFLOW.read_text(encoding="utf-8")

    def test_the_scan_sees_the_guards_and_js_tests(self) -> None:
        # Guards against the regexes silently matching nothing.
        self.assertGreaterEqual(len(python_guards_on_disk()), 10)
        self.assertGreaterEqual(len(python_guards_in_ci(self.workflow)), 10)
        self.assertGreaterEqual(len(js_tests_on_disk()), 5)
        self.assertGreaterEqual(len(js_tests_in_ci(self.workflow)), 5)

    def test_every_python_guard_runs_in_ci(self) -> None:
        missing = sorted(python_guards_on_disk() - python_guards_in_ci(self.workflow))
        self.assertEqual(missing, [], "add a `python3 <file>` step for each guard to .github/workflows/apple.yml")

    def test_every_python_guard_named_in_ci_exists(self) -> None:
        stale = sorted(python_guards_in_ci(self.workflow) - python_guards_on_disk())
        self.assertEqual(stale, [], "the CI step names a guard that is not in scripts/")

    def test_every_js_test_runs_in_ci(self) -> None:
        missing = sorted(js_tests_on_disk() - js_tests_in_ci(self.workflow))
        self.assertEqual(missing, [], "add each Architect test to the `node --test` step in apple.yml")

    def test_every_js_test_named_in_ci_exists(self) -> None:
        stale = sorted(js_tests_in_ci(self.workflow) - js_tests_on_disk())
        self.assertEqual(stale, [], "the CI step names an Architect test that does not exist")

    def test_this_guard_runs_in_ci(self) -> None:
        self.assertIn("scripts/test_ci_covers_guards.py", python_guards_in_ci(self.workflow))

    def test_pillow_is_installed_before_the_generator_guards(self) -> None:
        # Guards that import generate.py skip when Pillow is missing, so CI would pass with
        # them never run. The install step must come before the first of them.
        install = self.workflow.find("pip install --user")
        self.assertNotEqual(install, -1, "add a step that installs Pillow to apple.yml")
        self.assertIn("pillow", self.workflow[install:install + 200].lower())
        for guard in ("scripts/test_privacy_manifest.py", "scripts/test_icon_art_kept.py"):
            step = self.workflow.find(f"python3 {guard}")
            self.assertNotEqual(step, -1, f"{guard} must run in CI")
            self.assertLess(install, step, f"Pillow must be installed before {guard} runs")

    def test_parser_reads_step_lines(self) -> None:
        sample = (
            "      - name: x\n"
            "        run: python3 scripts/test_csp.py\n"
            "        run: node --test Extensions/Architect/tests/cid.test.mjs\n"
        )
        self.assertEqual(python_guards_in_ci(sample), {"scripts/test_csp.py"})
        self.assertEqual(js_tests_in_ci(sample), {"Extensions/Architect/tests/cid.test.mjs"})


if __name__ == "__main__":
    unittest.main()
