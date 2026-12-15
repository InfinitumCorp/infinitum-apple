# Security: inf512-v1 encryption

**There is no "AES-512".** inf512-v1 means *512-bit key material*: a 512-bit (64-byte) master key,
AES-256-XTS (which consumes a 512-bit key as two 256-bit halves), AES-256-GCM, and SHA-512-based
HKDF/HMAC. The house reference lives in `InfinitumCorp/infinitum-crypto`; this repo vendors its
Apple implementation byte-identically at upstream commit `6d7b7751354059ee594cf3635e9cdf07780da371`
(see `third_party/UPSTREAM.md`).

## What is covered, and where

| Data | Where it lives | Protection |
|---|---|---|
| Cumulus ID session (OAuth access token, profile JSON, expiry) | Keychain generic-password item, `Packages/InfinitumKit/Sources/InfinitumKit/SessionStore.swift` | Sealed as an INF5 AES-256-GCM envelope (`Packages/Inf5`, alg 1) under the device master before it is written to the Keychain; AAD binds header + info string |
| Device master key (64 random bytes) | Its own Keychain generic-password item (`<bundle-id>.inf512` / account `inf512-v1-master`), `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, created from `SecRandomCopyBytes` on first use — `AtRest.swift` `MasterKeyStore` | Keychain protection class; never committed, never synced (`ThisDeviceOnly`) |

Both apply to every product built from this repo (SCALVS.ai, METATRON¹⁰⁰™, :\ARCHITECT\™, FabriC++™,
$FIRM Wallet™, $Firmament Network™, VEIL</>™ and VEIL</>™ VPN) because they all share the
`InfinitumKit` shell.

The frozen envelope is `"INF5" | v=1 | alg | kdf=1 | flags=0 | salt(32) | nonce(12)/tweak(16) |
ciphertext | tag(16)/mac(64)`; known-answer vectors from `vectors/inf512-v1.json` are vendored at
`Packages/Inf5/Tests/Inf5Tests/inf512-v1.json` and verified on every CI run (macOS runner, Xcode),
along with tamper, wrong-key, wrong-info, migration and fallback tests in
`Packages/InfinitumKit/Tests/InfinitumKitTests/AtRestTests.swift`.

## Master-key storage and rotation

- One 64-byte master per app bundle per device. Subkeys come from HKDF-SHA-512 inside Inf5:
  salt = 32 fresh random bytes per envelope, info = `inf512-v1|infinitum-apple|at-rest|<store id>`
  (`AtRest.info(id:)`), so each record kind derives an independent subkey.
- **Rotation:** deleting the app's sign-in (`SessionStore.clear()`) also deletes the device master;
  the next sign-in generates a fresh one and everything re-seals under it then. There is no
  cross-device key transport or escrow: a lost device's sealed sessions are simply unreadable,
  which matches their value (a revocable OAuth token).
- **Loss behavior:** if the master item is removed while a session envelope remains, `load()`
  treats the unopenable envelope as no session — the person signs in again; nothing crashes.

## Migration

Sessions written by builds before inf512-v1 were plaintext JSON in the Keychain. `load()` detects
the absence of an INF5 header and decodes them as before; the next `save()` seals them
(`AtRest.migrateToGCM`, same semantics as the reference `migrateToGcm`). Migration is idempotent.
Callers only pass data this app wrote — see the reference caveat about plaintext that happens to
begin with a valid 8-byte INF5 header.

## Fallback

If the Keychain refuses to store or return a master key (rare: protected-data unavailable very
early in launch), sessions are stored as plaintext exactly as before this change and one warning
is logged (`os.Logger`, category "at-rest") per process. Sign-in still works; nothing crashes.
Behavior without a configured keystore is unchanged from the pre-inf512 build.

## Deliberately not covered (honest scope)

- **Transport.** TLS between the apps, Cumulus ID and the product web origins is untouched.
- **WKWebView storage.** Cookies, `sessionStorage["cumulus-id:<client>"]` handoff values, caches
  and other website data stay browser-managed (`WKWebsiteDataStore.default()`); Swift cannot seal
  inside WebKit's storage. Cleared wholesale on sign-out instead
  (VEIL, a browser: only the product's and Cumulus ID's data, so other sites stay signed in).
- **Searchable fields.** Nothing stored by this repo needs server-side search, so there are none —
  but anything future products add for search should not be sealed blindly into the same envelope.
- **Vendored Safari extension internals** (`Extensions/Architect/Resources/**`, JavaScript, owned
  by `InfinitumCorp/architect`) — its `chrome.storage` data is out of scope here.
- **Bundled config.** `Product.json` and assets are public-by-design product metadata, not secrets.
- **Metadata.** Envelope sizes, info strings and timing are visible.
- **Per-envelope MAC does not stop whole-envelope rollback/reordering.**
- Keys in a compromised running process, data before encryption / after decryption.
- XTS (+HMAC) is vendored and vector-tested (`Inf5Xts`) but unused here: no file/volume/local-DB
  surface exists in this shell yet. It is available for any that appear (≥16-byte payloads,
  16-byte tweak bound from sector/id). One local fix over the upstream Swift reference was needed
  (CommonCrypto holds sub-block tails for `CCCryptorFinal`; see `third_party/UPSTREAM.md`) — the
  envelope bytes are unchanged and the frozen vectors pass byte-for-byte on CI macOS.
- Not FIPS validated. Swift was compiled/tested only on CI macOS runners, not locally.
