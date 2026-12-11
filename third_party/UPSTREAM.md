# Vendored upstream

- Source repo: `InfinitumCorp/infinitum-crypto`, branch `feat/inf512-v1`
- Upstream commit: `6d7b7751354059ee594cf3635e9cdf07780da371`
  (most recent commit touching the copied files is `ebaac9a6c6edac74d8f4901fae3499fda9e0e572`)
- Copied byte-identical — verified by matching git blob hashes
  (`b35ec308…`, `fdf00874…`, `cb567cc5…`) after LF normalization (`* text=auto eol=lf`):
  - `ios/Sources/Inf5/Inf5.swift`  → `Packages/Inf5/Sources/Inf5/Inf5.swift`
  - `ios/Sources/Inf5/Xts.swift`   → `Packages/Inf5/Sources/Inf5/Xts.swift`
  - `vectors/inf512-v1.json`       → `Packages/Inf5/Tests/Inf5Tests/inf512-v1.json`
- Upstream `README.md` and `SECURITY-ENCRYPTION.md` copied verbatim into `third_party/inf512-v1/`.
- The only files written by hand here are `Packages/Inf5/Package.swift` and the test target,
  which consumes the frozen vectors. Envelope bytes are frozen; never edit the vendored sources.
- Two local files that are NOT vendored (see their headers):
  - `Packages/Inf5/Sources/Inf5/CCModeShim.swift` — restores `kCCModeXTS`, which newer Apple SDKs
    no longer export to Swift, and declares the SPI one-shot block APIs via their exported
    symbols (some SDK revisions do not ship CommonCryptorSPI.h to Swift).
  - `Packages/Inf5/Sources/Inf5/Xts.swift` — one fix over upstream (`Xts.swift` upstream commit
    `ebaac9a6`): CommonCrypto's XTS mode has no incremental path at all — in Apple's published
    corecrypto bridge the XTS mode descriptor leaves `mode_encrypt`/`mode_decrypt` NULL, so
    `CCCryptorUpdate` on an XTS cryptor returns `kCCParamError` for any input. The only working
    entry points are the one-shot tweaked APIs `CCCryptorEncryptDataBlock` /
    `CCCryptorDecryptDataBlock` (exactly what Apple's own XTS regression tests call). Upstream
    drove `CCCryptorUpdate` instead; upstream never executed its Swift on a device (its SECURITY
    doc says so), CI here runs the shared vectors on macOS, caught it, and the local copy is
    corrected. Envelope bytes are unchanged — the frozen vectors still pass byte-for-byte.
    Reported upstream for the next reference commit.
