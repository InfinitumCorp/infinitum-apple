import CommonCrypto

/// Not vendored — see third_party/UPSTREAM.md. Newer Apple SDKs no longer export the
/// `kCCModeXTS` identifier into Swift (Xcode 16.x: "cannot find 'kCCModeXTS' in scope"),
/// although CommonCrypto itself still implements mode 8; the upstream reference compiled
/// against an SDK that did export it. This module-level declaration restores the name the
/// vendored Xts.swift refers to. Value per Apple's CommonCryptor.h (CCMode enum).
let kCCModeXTS: UInt32 = 8
