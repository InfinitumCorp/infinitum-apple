#!/bin/bash
# Launch smoke check for a built macOS app binary (round 46).
#
# Runs the binary for a few seconds and fails only on a dynamic-loader error such as
# "Library not loaded: @rpath/AmplitudeCore.framework". That is the crash the LC_RPATH fix
# in scripts/generate.py prevents. Other output and exit codes are ignored: a headless CI
# runner may not show a window, and the check is only about the app loading its frameworks.
#
# Usage: scripts/check-macos-launch.sh <path-to-Contents/MacOS/binary> [seconds]
set -u

binary="${1:?usage: check-macos-launch.sh <binary> [seconds]}"
seconds="${2:-5}"

if [ ! -x "$binary" ]; then
  echo "::error::launch check: $binary is not an executable file" >&2
  exit 1
fi

log="$(mktemp -t launch-check)"
trap 'rm -f "$log"' EXIT

"$binary" >"$log" 2>&1 &
pid=$!
# Wait up to $seconds, but stop waiting as soon as the app exits (e.g. a dyld crash), so a fast
# failure is reported at once. A fixed sleep alone raced the app's startup on a loaded machine.
ticks=$((seconds * 10))
while [ "$ticks" -gt 0 ] && kill -0 "$pid" 2>/dev/null; do
  sleep 0.1
  ticks=$((ticks - 1))
done
# Still running after the wait: stop it. If it already exited (e.g. a dyld crash), nothing to kill.
kill "$pid" 2>/dev/null || true
wait "$pid" 2>/dev/null || true

if grep -Eq "Library not loaded|dyld\[[0-9]+\]|Symbol not found" "$log"; then
  echo "::error::$binary failed to load its frameworks at launch:" >&2
  grep -E "Library not loaded|dyld|Symbol not found" "$log" >&2
  exit 1
fi

echo "launch check OK: $binary ran for ${seconds}s without a loader error"
