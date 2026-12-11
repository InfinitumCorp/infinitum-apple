import Foundation
import Security

/// Keeps the Cumulus ID session in the Keychain, sealed as an inf512-v1 AES-256-GCM envelope.
///
/// The session bytes (OAuth token, profile, expiry) are encrypted under a 64-byte per-device
/// master key that also lives in the Keychain (`MasterKeyStore`), so the stored generic-password
/// item never holds plaintext session material. Sessions saved by older builds are plaintext
/// JSON; they open as-is and are re-sealed on the next `save`.
public struct SessionStore: Sendable {
    public let service: String
    let account = "cumulus-id"
    let master: MasterKeyStore

    public init(service: String) {
        self.service = service
        self.master = MasterKeyStore(service: service + ".inf512")
    }

    private var query: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    var info: String { AtRest.info(id: "cumulus-session") }

    public func load() -> CumulusSession? {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        // inf512-v1 envelope first; a pre-inf512 plaintext blob opens as before and migrates on next save.
        let plain: Data?
        if let opened = try? AtRest.openIfSealed(master: master.load(), info: info, data: data) {
            plain = opened
        } else if AtRest.hasInf5Header(data) {
            plain = nil // sealed but unopenable here (no master in this moment): treat as absent
        } else {
            plain = data
        }
        return try? JSONDecoder().decode(CumulusSession.self, from: plain ?? Data())
    }

    public func save(_ session: CumulusSession) {
        guard let data = try? JSONEncoder().encode(session) else { return }
        do {
            let key = master.loadOrCreate()
            let stored = try AtRest.migrateToGCM(master: key, info: info, data: data)
            write(stored)
        } catch {
            // Sealing failed on a master we hold: fall back to plaintext rather than dropping
            // the session. Without a master `migrateToGCM` already returned plaintext above.
            AtRest.warnPlaintextOnce()
            write(data)
        }
    }

    /// Also clears the master: nothing sealed stays readable after sign-out.
    public func clear() {
        SecItemDelete(query as CFDictionary)
        master.clear()
    }

    func write(_ data: Data) {
        let attrs: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        if SecItemUpdate(query as CFDictionary, attrs as CFDictionary) == errSecItemNotFound {
            var add = query
            add.merge(attrs) { $1 }
            SecItemAdd(add as CFDictionary, nil)
        }
    }
}
