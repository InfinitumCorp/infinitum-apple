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
    no longer export to Swift.
  - `Packages/Inf5/Sources/Inf5/Xts.swift` — one fix over upstream (`Xts.swift` upstream commit
    `ebaac9a6`): CommonCrypto's no-padding `CCCryptorUpdate` holds back sub-block tails and the
    ciphertext-stealing last block only comes out of `CCCryptorFinal`; upstream called Update
    alone and required `moved == data.count`, so every plaintext whose length is not a multiple
    of 16 threw `badKey`. Upstream never executed its Swift on a device (its SECURITY doc says
    so); CI here runs the shared vectors on macOS, caught it, and the local copy is corrected.
    Envelope bytes are unchanged — the frozen vectors still pass byte-for-byte. Reported
    upstream for the next reference commit.
