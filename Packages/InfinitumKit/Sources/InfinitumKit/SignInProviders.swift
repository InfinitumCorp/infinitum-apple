import Foundation

/// Social providers that Cumulus ID runs for its own sign-in (store rules, section 1).
/// Apps never add their own Google or Apple login; they only show a choice the server lists.
public enum SignInProvider: String, Sendable, CaseIterable {
    case google
    case apple
}

extension CumulusID {
    /// `GET <issuer origin>/api/auth/providers`. Only providers the server lists come back, so the
    /// app never offers a Google or Apple button that Cumulus ID does not run. Any failure (network,
    /// server error, unexpected body) gives an empty list, which keeps those buttons hidden.
    public func providers(issuer: URL, session: URLSession = .shared) async -> [SignInProvider] {
        var req = URLRequest(url: Self.providersURL(issuer))
        req.httpMethod = "GET"
        req.timeoutInterval = 5
        req.setValue("application/json", forHTTPHeaderField: "accept")
        guard let (data, response) = try? await session.data(for: req),
              let status = (response as? HTTPURLResponse)?.statusCode else { return [] }
        return Self.parseProviders(data, status: status)
    }

    /// The providers route on the issuer's origin. Issuers carry no path, so only scheme, host and port are kept.
    static func providersURL(_ issuer: URL) -> URL {
        var c = URLComponents()
        c.scheme = issuer.scheme ?? "https"
        c.host = issuer.host
        c.port = issuer.port
        c.path = "/api/auth/providers"
        return c.url!
    }

    /// Reads `["google", ...]` or `{ "providers": ["google", ...] }`. Names that the app does not
    /// know are dropped, and the result follows `SignInProvider.allCases` order. Pure, so it can be tested.
    static func parseProviders(_ data: Data, status: Int) -> [SignInProvider] {
        guard (200..<300).contains(status),
              let json = try? JSONSerialization.jsonObject(with: data) else { return [] }
        let names: [String]
        if let list = json as? [String] {
            names = list
        } else if let object = json as? [String: Any], let list = object["providers"] as? [String] {
            names = list
        } else {
            return []
        }
        let offered = Set(names.map { $0.lowercased() })
        return SignInProvider.allCases.filter { offered.contains($0.rawValue) }
    }
}
