import Foundation

/// What the VEIL address bar should do with what the person typed.
public enum VeilAddressResult: Equatable, Sendable {
    /// Load this page.
    case navigate(URL)
    /// Nothing usable was typed (empty or whitespace only).
    case empty
    /// Refused: the scheme is not allowed in VEIL (for example file:, javascript:, data:).
    case blocked(scheme: String)
}

/// Pure, UI-free rules for the VEIL address bar: decide between a page, a search and a refusal.
/// Only http and https pages are ever loaded. Anything with another scheme is refused, never opened.
public enum VeilAddressInput {
    /// Search used for free text. The query is percent-encoded before it is appended.
    public static let searchTemplate = "https://duckduckgo.com/?q="

    private static let allowedSchemes: Set<String> = ["http", "https"]

    public static func resolve(_ raw: String, searchTemplate: String = searchTemplate) -> VeilAddressResult {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return .empty }

        if let scheme = explicitScheme(in: text) {
            guard allowedSchemes.contains(scheme) else { return .blocked(scheme: scheme) }
            if let url = URL(string: text), url.host?.isEmpty == false {
                return .navigate(url)
            }
            return searchResult(for: text, template: searchTemplate)
        }

        if looksLikeHost(text), let url = URL(string: "https://" + text) {
            return .navigate(url)
        }
        return searchResult(for: text, template: searchTemplate)
    }

    /// Returns the lowercased scheme when the text starts with "<scheme>:", for example "file:" or "https:".
    /// A bare "host:port" is not treated as a scheme when the part after the colon is only digits.
    static func explicitScheme(in text: String) -> String? {
        guard let colon = text.firstIndex(of: ":") else { return nil }
        let candidate = String(text[..<colon])
        let after = text[text.index(after: colon)...]
        guard candidate.range(of: #"^[A-Za-z][A-Za-z0-9+.\-]*$"#, options: .regularExpression) != nil else { return nil }
        // "host:8080" or "host:8080/path" is a host with a port, not a scheme.
        let portPattern = #"^[0-9]+(/.*)?$"#
        if after.range(of: portPattern, options: .regularExpression) != nil { return nil }
        return candidate.lowercased()
    }

    /// A single token with a dot and a plausible top-level label, such as "example.com" or "a.b.org/path".
    static func looksLikeHost(_ text: String) -> Bool {
        guard !text.contains(where: { $0.isWhitespace }) else { return false }
        let hostPart = text.split(separator: "/", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? text
        let labels = hostPart.split(separator: ".", omittingEmptySubsequences: false)
        guard labels.count >= 2, let tld = labels.last, tld.count >= 2 else { return false }
        return labels.allSatisfy { !$0.isEmpty }
            && tld.allSatisfy { $0.isLetter }
    }

    static func searchResult(for query: String, template: String) -> VeilAddressResult {
        let allowed = CharacterSet.urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&+=?#"))
        guard let encoded = query.addingPercentEncoding(withAllowedCharacters: allowed),
              let url = URL(string: template + encoded) else {
            return .empty
        }
        return .navigate(url)
    }
}
