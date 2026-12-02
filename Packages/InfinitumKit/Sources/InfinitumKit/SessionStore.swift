import Foundation
import Security

/// Where the Cumulus ID session is kept. `AppModel` depends on this, so tests can pass an in-memory store.
public protocol SessionStoring: Sendable {
    func load() -> CumulusSession?
    func save(_ session: CumulusSession)
    func clear()
}

/// Keeps the Cumulus ID session in the Keychain, never in UserDefaults.
public struct SessionStore: SessionStoring {
    public let service: String
    let account = "cumulus-id"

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

    public func load() -> CumulusSession? {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return try? JSONDecoder().decode(CumulusSession.self, from: data)
    }

    public func save(_ session: CumulusSession) {
        guard let data = try? JSONEncoder().encode(session) else { return }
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

    public func clear() {
        SecItemDelete(query as CFDictionary)
    }
}
