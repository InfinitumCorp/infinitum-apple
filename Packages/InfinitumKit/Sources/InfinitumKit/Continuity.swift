import Foundation

/// Decides which page of the product may be offered to another device (Handoff) and what the
/// Spotlight entry for the product says. Pure logic: no UIKit, no CoreSpotlight, so it is tested
/// on every platform.
///
/// Privacy rules: only https product pages are offered. Query strings and fragments are dropped
/// because they can carry session or handoff material. Sign-in, account and API paths are never
/// offered. Nothing here reads user data.
public enum Continuity {
    /// The NSUserActivity type a product declares in Info.plist (`NSUserActivityTypes`).
    public static func activityType(for product: ProductConfig) -> String {
        "app.infinitum.\(product.id).browse"
    }

    /// First path segments that must never leave the device through Handoff.
    static let privatePathPrefixes: Set<String> = [
        "auth", "login", "signin", "sign-in", "signup", "sign-up", "oauth", "cid",
        "account", "settings", "api", "logout", "callback",
    ]

    /// The URL that may be offered to another device, or nil when this page must stay here.
    public static func shareableURL(_ url: URL, product: ProductConfig) -> URL? {
        guard url.scheme?.lowercased() == "https", product.keepsInApp(url) else { return nil }
        if url.user != nil || url.password != nil { return nil }
        let firstSegment = url.pathComponents
            .first { $0 != "/" }?
            .lowercased()
        if let firstSegment, privatePathPrefixes.contains(firstSegment) { return nil }
        guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        parts.query = nil
        parts.fragment = nil
        return parts.url
    }
}

/// The Spotlight entry for a product: its name, tagline and home page. Only public product
/// information is indexed, never a user page or any account data.
public struct SpotlightEntry: Equatable, Sendable {
    public let uniqueIdentifier: String
    public let domainIdentifier: String
    public let title: String
    public let contentDescription: String
    public let keywords: [String]
    public let contentURL: URL

    public init(product: ProductConfig) {
        uniqueIdentifier = "app.infinitum.\(product.id)"
        domainIdentifier = "app.infinitum.\(product.id)"
        title = product.name
        contentDescription = product.tagline
        keywords = Array(Set([product.name, product.id, "Infinitum"])).sorted()
        contentURL = product.home
    }
}
