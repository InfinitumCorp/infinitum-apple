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
    /// The product's privacy policy page (store rules, section 3). Nil until the product's URL is
    /// supplied, and the in-app link stays hidden. Only https URLs are kept.
    public var privacyURL: URL?
    /// The public web page where people request account deletion (store rules, section 2; Google
    /// Play needs a public URL for this). Nil until the product's page is supplied, and the in-app
    /// menu item stays hidden. Only https URLs are kept.
    public var accountDeletionURL: URL?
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
        callbackScheme: String? = nil, analytics: Bool = false, handoffFragment: Bool = false,
        privacyURL: URL? = nil, accountDeletionURL: URL? = nil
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
        self.privacyURL = Self.httpsOnly(privacyURL)
        self.accountDeletionURL = Self.httpsOnly(accountDeletionURL)
    }

    /// Keeps only https URLs. Anything else (http, a custom scheme, nil) becomes nil.
    static func httpsOnly(_ url: URL?) -> URL? {
        guard let url, url.scheme?.lowercased() == "https", url.host?.isEmpty == false else { return nil }
        return url
    }

    /// Decodes a `Product.json`. Optional keys fall back to the same defaults as `init`, so a
    /// hand-edited file with a key left out still loads. Analytics defaults to off: a missing key
    /// can never turn tracking on.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        tagline = try c.decode(String.self, forKey: .tagline)
        clientId = try c.decode(String.self, forKey: .clientId)
        home = try c.decode(URL.self, forKey: .home)
        mirrors = try c.decodeIfPresent([URL].self, forKey: .mirrors) ?? []
        issuers = try c.decodeIfPresent([URL].self, forKey: .issuers)
            ?? [URL(string: "https://id.cumuluscloud.app")!]
        inAppHosts = try c.decodeIfPresent([String].self, forKey: .inAppHosts) ?? []
        signIn = try c.decodeIfPresent(SignInMode.self, forKey: .signIn) ?? .embedded
        returnURL = try c.decodeIfPresent(URL.self, forKey: .returnURL)
        callbackScheme = try c.decodeIfPresent(String.self, forKey: .callbackScheme)
        analytics = try c.decodeIfPresent(Bool.self, forKey: .analytics) ?? false
        handoffFragment = try c.decodeIfPresent(Bool.self, forKey: .handoffFragment) ?? false
        safariExtension = try c.decodeIfPresent(String.self, forKey: .safariExtension)
        privacyURL = Self.httpsOnly(try c.decodeIfPresent(URL.self, forKey: .privacyURL))
        accountDeletionURL = Self.httpsOnly(try c.decodeIfPresent(URL.self, forKey: .accountDeletionURL))
        signInOptional = try c.decodeIfPresent(Bool.self, forKey: .signInOptional)
        browser = try c.decodeIfPresent(Bool.self, forKey: .browser)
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

    /// The `sessionStorage` key the shared Cumulus ID button reads (`cumulus-id:<client>`).
    public var storageKey: String { "cumulus-id:\(clientId)" }

    /// The origin to try after `current` failed to load: the next entry in `[home] + mirrors`,
    /// matched by host. Nil when `current` is not in the list or is the last entry.
    public func nextOrigin(after current: URL) -> URL? {
        let all = [home] + mirrors
        guard let host = current.host?.lowercased(),
              let i = all.firstIndex(where: { $0.host?.lowercased() == host }), i + 1 < all.count else { return nil }
        return all[i + 1]
    }
}
