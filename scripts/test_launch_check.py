#!/usr/bin/env python3
"""Tests for scripts/check-macos-launch.sh (stdlib only).

The real check runs a built macOS app, which CI does with xcodegen on a Mac. These tests use
fake executables instead, to show the script fails on a loader error and passes on a run that
stays up. Each fake lives in its own temporary directory, outside the repo.
"""
import os
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SCRIPT = REPO / "scripts" / "check-macos-launch.sh"


def write_fake(directory: Path, name: str, body: str) -> Path:
    path = directory / name
    path.write_text("#!/bin/bash\n" + body + "\n")
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return path


def run_check(binary: Path, seconds: str = "3") -> subprocess.CompletedProcess:
    # The window is wider than the fake's startup, so a loaded machine cannot miss its echo.
    return subprocess.run(
        ["bash", str(SCRIPT), str(binary), seconds],
        capture_output=True,
        text=True,
        timeout=60,
    )


# check-macos-launch.sh is a macOS script and these fakes are bash scripts. Windows has no Git
# Bash on the bash in PATH (WSL's bash cannot read a Windows path), so the class runs on macOS CI only.
@unittest.skipIf(sys.platform == "win32", "check-macos-launch.sh is macOS-only; covered by macOS CI")
class LaunchCheckTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="launch-check-test-")
        self.dir = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_script_exists(self) -> None:
        self.assertTrue(SCRIPT.is_file(), f"missing {SCRIPT}")

    def test_loader_error_fails_the_check(self) -> None:
        # Mirrors the crash the runpath fix prevents: dyld cannot find AmplitudeCore.
        app = write_fake(
            self.dir,
            "crashing-app",
            'echo "dyld[4242]: Library not loaded: @rpath/AmplitudeCore.framework" >&2\nexit 6',
        )
        result = run_check(app)
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("Library not loaded", result.stderr)

    def test_loader_error_returns_without_waiting_for_the_window(self) -> None:
        # The app dies at once, so the check must not sit out a 30 s window before reporting it.
        app = write_fake(
            self.dir,
            "crashing-fast-app",
            'echo "dyld[7]: Library not loaded: @rpath/AmplitudeCore.framework" >&2\nexit 6',
        )
        started = time.monotonic()
        result = run_check(app, seconds="30")
        elapsed = time.monotonic() - started
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertLess(elapsed, 15)

    def test_symbol_error_fails_the_check(self) -> None:
        app = write_fake(
            self.dir,
            "symbol-app",
            'echo "dyld[99]: Symbol not found: _foo" >&2\nexec sleep 10',
        )
        result = run_check(app)
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_app_that_stays_up_passes(self) -> None:
        # exec, so the kill from the check lands on the sleep itself and no orphan keeps running.
        app = write_fake(self.dir, "running-app", "exec sleep 30")
        started = time.monotonic()
        result = run_check(app, seconds="2")
        elapsed = time.monotonic() - started
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("launch check OK", result.stdout)
        # It must stop the app, not wait for the 30 s sleep to finish.
        self.assertLess(elapsed, 20)

    def test_other_exit_is_not_a_loader_failure(self) -> None:
        # A non-dyld crash, such as a headless UI error, is not what this check is for.
        app = write_fake(self.dir, "ui-error-app", 'echo "no window server" >&2\nexit 1')
        result = run_check(app)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_missing_binary_fails(self) -> None:
        result = run_check(self.dir / "does-not-exist")
        self.assertNotEqual(result.returncode, 0)


if __name__ == "__main__":
    unittest.main()
