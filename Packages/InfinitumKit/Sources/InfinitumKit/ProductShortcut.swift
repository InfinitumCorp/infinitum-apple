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

/// The reason the shortcut could not open a page. Shown by Shortcuts instead of a silent failure.
@available(iOS 18.0, macOS 15.0, *)
public enum OpenProductError: Error, CustomLocalizedStringResourceConvertible {
    case noHomePage

    public var localizedStringResource: LocalizedStringResource {
        "This app has no home page to open."
    }
}
#endif
