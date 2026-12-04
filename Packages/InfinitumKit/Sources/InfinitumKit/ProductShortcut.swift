import Foundation
#if canImport(AppIntents)
import AppIntents
#endif

/// The "Open <product>" shortcut: what the Shortcuts app and Siri do for a product. Pure logic
/// first (tested on every platform); the App Intent below only forwards to it.
///
/// Privacy rules match Handoff and Spotlight: the shortcut opens the product's public home page
/// and nothing else. It never carries a session, a user id or a private path.
public enum ProductShortcut {
    /// The title shown in Shortcuts and Siri, e.g. "Open SCALVS.ai".
    public static func title(for product: ProductConfig) -> String {
        "Open \(product.name)"
    }

    /// The page the shortcut opens, or nil when the product's home page is not an https URL
    /// without credentials. Product home pages are already https by decoding, so this guards
    /// against a bad bundle rather than a normal case.
    public static func openURL(for product: ProductConfig) -> URL? {
        let home = product.home
        guard home.scheme?.lowercased() == "https", home.user == nil, home.password == nil else {
            return nil
        }
        return home
    }

    /// The title shown in Shortcuts and Siri for the privacy policy, e.g. "Open SCALVS.ai Privacy Policy".
    public static func privacyTitle(for product: ProductConfig) -> String {
        "Open \(product.name) Privacy Policy"
    }

    /// The privacy policy page the shortcut opens, or nil when the product sets none or the page
    /// is not an https URL without credentials. Like the home page, it is public and signed out.
    public static func privacyPolicyURL(for product: ProductConfig) -> URL? {
        guard let policy = product.privacyURL else { return nil }
        guard policy.scheme?.lowercased() == "https", policy.user == nil, policy.password == nil else {
            return nil
        }
        return policy
    }
}

#if canImport(AppIntents)
/// "Open <product>" as an App Intent. It opens the product home page in the default browser,
/// so it works signed out. It shows up in the Shortcuts app once the app is installed.
// OpensIntent and OpenURLIntent are iOS 18 / macOS 15 APIs. The intent is gated to match, so the
// package still builds for its iOS 17 / macOS 14 floor; the Shortcuts action needs iOS 18 or macOS 15.
@available(iOS 18.0, macOS 15.0, *)
public struct OpenProductIntent: AppIntent {
    public static var title: LocalizedStringResource = "Open Product"
    public static var description = IntentDescription(
        "Opens this Infinitum app's home page."
    )
    /// Opens the app's own window is not needed: the page opens in the browser.
    public static var openAppWhenRun: Bool = false

    public init() {}

    public func perform() async throws -> some IntentResult & OpensIntent {
        let product = ProductConfig.bundled()
        guard let url = ProductShortcut.openURL(for: product) else {
            throw OpenProductError.noHomePage
        }
        return .result(opensIntent: OpenURLIntent(url))
    }
}

/// "Open <product> Privacy Policy" as an App Intent. Opens the product's public privacy policy
/// page in the browser, signed out, so reviewers and users can reach it from Shortcuts or Siri.
@available(iOS 18.0, macOS 15.0, *)
public struct OpenPrivacyPolicyIntent: AppIntent {
    public static var title: LocalizedStringResource = "Open Privacy Policy"
    public static var description = IntentDescription(
        "Opens this Infinitum app's privacy policy."
    )
    public static var openAppWhenRun: Bool = false

    public init() {}

    public func perform() async throws -> some IntentResult & OpensIntent {
        let product = ProductConfig.bundled()
        guard let url = ProductShortcut.privacyPolicyURL(for: product) else {
            throw OpenProductError.noPrivacyPolicy
        }
        return .result(opensIntent: OpenURLIntent(url))
    }
}

/// The reason the shortcut could not open a page. Shown by Shortcuts instead of a silent failure.
@available(iOS 18.0, macOS 15.0, *)
public enum OpenProductError: Error, CustomLocalizedStringResourceConvertible {
    case noHomePage
    case noPrivacyPolicy

    public var localizedStringResource: LocalizedStringResource {
        switch self {
        case .noHomePage: "This app has no home page to open."
        case .noPrivacyPolicy: "This app has no privacy policy to open."
        }
    }
}
#endif
