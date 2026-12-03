# PROGRESS

Overnight build log for branch `feat/apple-build-2026-12-03`. Newest entries first.

The full log through round 61 (about 295 KB) is kept unchanged in `PROGRESS-archive-rounds-1-61.md`. This file holds the current state only.

## Current state (after round 62)

- **Store rules** (`~/10h-qwen-free/STORE-LAUNCH-RULES.md`), covered by guards in `scripts/`:
  - Section 0, Cognito removed: `scripts/test_no_cognito.py`, run in CI.
  - Section 1, sign-in names Google and Apple; the provider list comes from the server only (`SignInProvidersTests`).
  - Section 2, in-app Delete account: the deletion API is nil unless the product config sets it.
  - Section 3, privacy manifests and required-reason APIs: `scripts/test_privacy_manifest.py`, `scripts/test_required_reason_apis.py`.
  - Section 4, no Android project; encryption flag checked in the guards.
  - Section 5, HRVST: no HRVST code in this clone. Decision is William's.
- **Apple team**: `DEVELOPMENT_TEAM: "WBD4HHG5RP"` is set in `scripts/generate.py`.
- **macOS runpath**: `scripts/generate.py` sets `LD_RUNPATH_SEARCH_PATHS[sdk=macosx*]` to `@executable_path/../Frameworks`, and the iOS value stays as it was.
- **Amplitude**: page views and sessions only (`ProductAnalytics.swift`).
- **Launch check**: `scripts/check-macos-launch.sh` polls for early exit and fails on a dyld error (round 61).

## Verified green on this branch (round 62)

- `swift test` in `Packages/InfinitumKit`: 138 tests, 0 failures, 0 unexpected, on three runs.
  - The first run also printed "Some test targets reported failures: InfinitumKitTests (XCTest)" with no failing test named. Its XCTest summary showed 138 of 138 passing. The next two runs were clean, so the cause is unknown.
  - If the note returns, save the full output to a file and check the test names.
- `python3 -I -m unittest discover -s scripts -p "test_*.py"` (repo root): 77 tests, OK (2 skipped).

## Blocked (needs a person or another repo)

- **xcodegen is not installed.** `brew` needs approval. Until it is installed, `project.yml` cannot be regenerated, and there has been no Release macOS build, no `otool -l` check of LC_RPATH, and no launch check of a built `.app`. This is the one unverified brief item.
- **Cumulus ID (infinitum-nexus, not this repo):** the account deletion route (`accountDeletionAPI`) and the `provider=` hint on the authorize request. Apps add direct Google and Apple buttons only after the hint exists.
- **Apple sign-in server credentials** (Services ID, key, `.p8`) go on the ID server at deploy. Redeploying the ID server needs William's OK.
- **William's decisions:** per-product `privacyURL` and `accountDeletionURL`; the HRVST consent gate (store rule 5).
- **Working tree, deliberately not committed:**
  - `Packages/InfinitumKit/Sources/InfinitumKit/ProductAnalytics.swift`: the one-line `_ =` change on `amplitude.track`, William's call.
  - `Packages/InfinitumKit/Package.resolved`: untracked.
  - Icon PNG churn under `Apps/*/Assets.xcassets/AppIcon.appiconset/`.

## Round 62 (2026-12-03)

Overnight builder run. The brief asked for round 60, but the log already held round 61, so this is 62.

### Done
- Archived the full log to `PROGRESS-archive-rounds-1-61.md`, unchanged, so the history is kept.
- Rewrote `PROGRESS.md` as the current-state summary above. It was about 295 KB and could not be read in one pass.
- `scripts/test_no_cognito.py`: added the archive to the skip list. The archive names Cognito in prose, as the log did before, and the guard still scans everything else.

### Checked, not changed
- No TODO, FIXME or stub markers in `Apps/`, `Packages/` or `Extensions/`.
- No builder-sized item is unblocked. The open items above all need a tool install, another repo, or a decision from William.

### Next step
- Install `xcodegen` (needs approval), then run `xcodegen generate`, a Release macOS build with `CODE_SIGNING_ALLOWED=NO`, `otool -l` on the binary, and `scripts/check-macos-launch.sh`.

## Rules in force
- No push, merge, rebase, reset --hard, branch switch, or deploy from the builder.
- No secrets or keys in the repo or in logs. Never invent client IDs, team IDs or keys.
- Sign-in is Cumulus ID only, with Google and Apple inside it. No app-local passwords or PINs.
- Amplitude is limited to page views and sessions. CSP may add only `https://api2.amplitude.com` and `https://api.amplitude.com` to connect-src.
- Do not change UI layout or branding. Do not touch OmniRoute, llama-server, OpenBot, models, or other repos.
