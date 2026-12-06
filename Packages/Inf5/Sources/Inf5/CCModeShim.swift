import CommonCrypto

/// Not vendored — see third_party/UPSTREAM.md.
///
/// Newer Apple SDKs no longer export the `kCCModeXTS` identifier into Swift (Xcode 16.x:
/// "cannot find 'kCCModeXTS' in scope"), although CommonCrypto itself still implements the
/// mode. Value per Apple's published CommonCrypto sources (Private/CommonCryptorSPI.h).
let kCCModeXTS: UInt32 = 8

/// The XTS one-shot block APIs. Some SDK revisions do not ship CommonCryptorSPI.h to Swift,
/// but the symbols remain exported by libCommonCrypto; declared against the raw symbols so
/// every SDK revision links. These are the only entry points that can run XTS: corecrypto's
/// XTS mode exposes no incremental `mode_encrypt`, so `CCCryptorUpdate` returns kCCParamError
/// on an XTS cryptor (per Apple's published CommonCryptor.c; their own regression tests use
/// exactly these one-shot calls).
@_silgen_name("CCCryptorEncryptDataBlock")
func Inf5CCEncryptDataBlock(_ cryptor: CCCryptorRef, _ tweak: UnsafeRawPointer?,
                            _ dataIn: UnsafeRawPointer?, _ dataLength: Int,
                            _ dataOut: UnsafeMutableRawPointer?) -> CCCryptorStatus

@_silgen_name("CCCryptorDecryptDataBlock")
func Inf5CCDecryptDataBlock(_ cryptor: CCCryptorRef, _ tweak: UnsafeRawPointer?,
                            _ dataIn: UnsafeRawPointer?, _ dataLength: Int,
                            _ dataOut: UnsafeMutableRawPointer?) -> CCCryptorStatus
