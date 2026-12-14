import Foundation

/// How the native "Sign in with Cumulus ID" button reaches Cumulus ID.
public enum SignInMode: String, Codable, Sendable {
    /// The system browser sheet (ASWebAuthenticationSession). Needs a return page on the product
    /// origin that bounces `?code&state` to `callbackScheme://cid` (rchtch.app/cid-return.html does).
    case system
    /// Cumulus ID opens inside the app and the redirect back to the product origin is caught before
    /// it loads. Works with every origin Cumulus ID already accepts, with no server change.
    case embedded
}

/// One product's settings, read from `Product.json` in the app bundle.
public struct ProductConfig: Codable, Sendable, Equatable {
    /// Short id, e.g. "scalvs". Also the analytics app name and user-agent tag.
    public var id: String
    /// Display name with marks, e.g. "SCALVS.ai".
    public var name: String
    public var tagline: String
    /// Cumulus ID client id (see infinitum-nexus packages/cid/src/id-clients.ts).
    public var clientId: String
    /// The product web app.
    public var home: URL
    /// Mirrors of the web app to try, in order, when `home` cannot be reached (e.g. from Russia).
    public var mirrors: [URL]
    /// Cumulus ID issuers in order of preference; later ones are mirrors reachable without a VPN.
    public var issuers: [URL]
    /// Extra hosts that stay inside the app (besides home and the mirrors).
    public var inAppHosts: [String]
    public var signIn: SignInMode
    /// `.system` only: the https return page Cumulus ID redirects to.
    public var returnURL: URL?
    /// `.system` only: the scheme the return page opens.
    public var callbackScheme: String?
    /// Amplitude page views and sessions. Off for excluded products (VEIL, internal, defense).
    public var analytics: Bool
    /// The web app reads `#cid_handoff=` on first load (:\ARCHITECT\ Podium does).
    public var handoffFragment: Bool
    /// Bundle id of the Safari Web Extension shipped inside this app, if any.
    public var safariExtension: String?
    /// True when the app opens straight into the product and Cumulus ID sign-in is an optional
    /// action in the account menu, never a gate (VEIL: a browser loads with no log-in).
    public var signInOptional: Bool?
    /// True when the product is a web browser: every web page (a search engine's results, the
    /// sites they link to) loads inside the app instead of opening another browser.
    public var browser: Bool?

    public init(
        id: String, name: String, tagline: String, clientId: String, home: URL,
        mirrors: [URL] = [], issuers: [URL] = [URL(string: "https://id.cumuluscloud.app")!],
        inAppHosts: [String] = [], signIn: SignInMode = .embedded, returnURL: URL? = nil,
        callbackScheme: String? = nil, analytics: Bool = false, handoffFragment: Bool = false
    ) {
        self.id = id
        self.name = name
        self.tagline = tagline
        self.clientId = clientId
        self.home = home
        self.mirrors = mirrors
        self.issuers = issuers
        self.inAppHosts = inAppHosts
        self.signIn = signIn
        self.returnURL = returnURL
        self.callbackScheme = callbackScheme
        self.analytics = analytics
        self.handoffFragment = handoffFragment
    }

    /// The `Product.json` bundled with the app.
    public static func bundled(_ bundle: Bundle = .main) -> ProductConfig {
        guard let url = bundle.url(forResource: "Product", withExtension: "json") else {
            fatalError("Product.json is missing from the app bundle")
        }
        do {
            return try decode(Data(contentsOf: url))
        } catch {
            fatalError("Product.json is invalid: \(error)")
        }
    }

    public static func decode(_ data: Data) throws -> ProductConfig {
        try JSONDecoder().decode(ProductConfig.self, from: data)
    }

    /// Every host the web view keeps in the app. Lowercased.
    public var appHosts: [String] {
        var out = ([home] + mirrors).compactMap { $0.host?.lowercased() }
        out.append(contentsOf: inAppHosts.map { $0.lowercased() })
        var seen = Set<String>()
        return out.filter { seen.insert($0).inserted }
    }

    /// False for products that open straight in with sign-in as an option (see `signInOptional`).
    public var requiresSignIn: Bool { signInOptional != true }

    /// True when the URL belongs to this product (or, for a browser, is any web page) and should
    /// load inside the app.
    public func keepsInApp(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
              let host = url.host?.lowercased() else { return false }
        return browser == true || appHosts.contains(host)
    }

    /// Whether a web page may hand `url` to another app (the system browser, Mail, Phone, an app
    /// link). Web addresses may; other schemes only from the product's own https pages, or from a
    /// link in the main frame of any other page, so a site or ad frame can't launch apps by itself.
    /// Local files, file shares and in-page schemes never leave the web view.
    public func mayOpenExternally(
        _ url: URL, sourceScheme: String, sourceHost: String, sourceIsMain: Bool, linkActivated: Bool
    ) -> Bool {
        guard let scheme = url.scheme?.lowercased() else { return false }
        if scheme == "https" || scheme == "http" { return true }
        if ["about", "afp", "blob", "data", "file", "javascript", "nfs", "smb"].contains(scheme) { return false }
        if sourceScheme.lowercased() == "https" && appHosts.contains(sourceHost.lowercased()) { return true }
        return sourceIsMain && linkActivated
    }

    /// The title of a page's `alert()` or `confirm()` dialog. The product's name only for its own
    /// https pages; any other site or frame is named by its host, so it can't speak as the app.
    public func dialogTitle(sourceScheme: String, sourceHost: String) -> String {
        let host = sourceHost.lowercased()
        if sourceScheme.lowercased() == "https" && appHosts.contains(host) { return name }
        return host.isEmpty ? "A web page" : host
    }

    /// Whether signing out removes a site's stored web data. `recordName` is the site as
    /// `WKWebsiteDataRecord.displayName` gives it, usually a registrable domain. Everything goes,
    /// except in a browser, where only the product's and Cumulus ID's data does: signing out must
    /// not sign the person out of every other site they use.
    public func signOutClears(recordName: String) -> Bool {
        guard browser == true else { return true }
        let name = recordName.lowercased()
        guard !name.isEmpty else { return false }
        let ours = appHosts + issuers.compactMap { $0.host?.lowercased() }
        return ours.contains { $0 == name || $0.hasSuffix("." + name) }
    }

    /// The `sessionStorage` key the shared Cumulus ID button reads (`cumulus-id:<client>`).
    public var storageKey: String { "cumulus-id:\(clientId)" }
}
