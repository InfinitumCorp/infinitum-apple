import Foundation
import Inf5
import Security
import os

/// The 64-byte inf512-v1 master key for this device, held in the Keychain as a generic password.
/// Created on first use from secure random; never leaves the device, never enters git.
///
/// One master per app bundle (`service` = the bundle id): sessions, prefs and other at-rest data
/// of one product all derive their subkeys from it through HKDF-SHA-512 inside Inf5.
public struct MasterKeyStore: Sendable {
    public let service: String
    let account = "inf512-v1-master"

    public init(service: String) {
        self.service = service
    }

    private var query: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    /// The stored master key, if one exists.
    public func load() -> Data? {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data,
              data.count == Inf5.masterLen else { return nil }
        return data
    }

    /// The master key, creating one from secure random on first call. `nil` when the Keychain
    /// refuses (callers fall back to plaintext and log one warning).
    public func loadOrCreate(random: () -> [UInt8] = { var b = [UInt8](repeating: 0, count: Inf5.masterLen); _ = SecRandomCopyBytes(kSecRandomDefault, b.count, &b); return b }) -> Data? {
        if let existing = load() { return existing }
        let fresh = Data(random())
        var add = query
        add[kSecValueData as String] = fresh
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        guard SecItemAdd(add as CFDictionary, nil) == errSecSuccess else { return nil }
        return fresh
    }

    /// Removes the master. Sessions sealed under it become unreadable (they are cleared too).
    public func clear() {
        SecItemDelete(query as CFDictionary)
    }
}

/// inf512-v1 at-rest helpers over the vendored `Inf5` package (kept out of the vendored sources).
public enum AtRest {
    static let logger = Logger(subsystem: "app.infinitum", category: "at-rest")
    /// Warn once per process about falling back to plaintext.
    nonisolated(unsafe) static var warnedPlaintext = false

    /// `infoString` for anything this shell persists. Binds the exact store (`id`) so two records
    /// never share a subkey derivation.
    public static func info(id: String) -> String {
        Inf5.info(product: "infinitum-apple", purpose: "at-rest", id: id)
    }

    /// True when `data` starts with a well-formed frozen INF5 header (version 1, kdf 1, flags 0).
    /// Only ever consult it on data this app wrote; a plaintext blob that happens to begin with a
    /// valid header would be treated as already-sealed (same caveat as the reference `migrateToGcm`).
    public static func hasInf5Header(_ data: Data) -> Bool {
        let m = Array(data.prefix(8))
        guard m.count == 8 else { return false }
        return m[0] == 0x49 && m[1] == 0x4e && m[2] == 0x46 && m[3] == 0x35
            && m[4] == 1 && m[6] == 1 && m[7] == 0
    }

    /// Migration: returns `data` unchanged when it is already an INF5 envelope, otherwise seals it.
    /// Throws only what `Inf5.sealGCM` throws (a bad master); legacy data passes through verbatim
    /// when no master is available, so callers never lose plaintext.
    public static func migrateToGCM(master: Data?, info: String, data: Data) throws -> Data {
        if hasInf5Header(data) { return data }
        guard let master else {
            warnPlaintextOnce()
            return data
        }
        return try Inf5.sealGCM(master: master, info: info, plaintext: data)
    }

    /// Opens an INF5 GCM envelope. Legacy/plaintext input returns `nil` — callers decide how to
    /// treat pre-inf512 data (usually decode it as plaintext, then migrate on the next write).
    public static func openIfSealed(master: Data?, info: String, data: Data) throws -> Data? {
        guard hasInf5Header(data) else { return nil }
        guard let master else { throw Inf5Error.badKey }
        return try Inf5.openGCM(master: master, info: info, envelope: data)
    }

    static func warnPlaintextOnce() {
        if !warnedPlaintext {
            warnedPlaintext = true
            logger.warning("inf512-v1: no master key available — storing at-rest data unencrypted")
        }
    }
}
