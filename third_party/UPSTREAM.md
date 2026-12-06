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
