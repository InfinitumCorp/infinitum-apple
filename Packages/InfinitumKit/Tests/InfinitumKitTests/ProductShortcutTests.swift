import XCTest
@testable import InfinitumKit

final class ProductShortcutTests: XCTestCase {
    private func product(home: String) -> ProductConfig {
        ProductConfig(
            id: "scalvs", name: "SCALVS.ai", tagline: "Scalable vision.",
            clientId: "scalvs", home: URL(string: home)!
        )
    }

    func testTitleNamesTheProduct() {
        XCTAssertEqual(ProductShortcut.title(for: product(home: "https://scalvs.app")), "Open SCALVS.ai")
    }

    func testOpensTheHomePageOverHTTPS() {
        let p = product(home: "https://scalvs.app")
        XCTAssertEqual(ProductShortcut.openURL(for: p), URL(string: "https://scalvs.app"))
    }

    func testRefusesANonHTTPSHomePage() {
        XCTAssertNil(ProductShortcut.openURL(for: product(home: "http://scalvs.app")))
    }

    func testRefusesAHomePageWithCredentials() {
        // A shortcut must never open a URL that carries a login.
        XCTAssertNil(ProductShortcut.openURL(for: product(home: "https://user:secret@scalvs.app")))
    }

    func testTheShortcutNeverCarriesASessionOrPrivatePath() {
        // The shortcut opens the public home page only: no path of its own is added.
        let p = product(home: "https://scalvs.app")
        XCTAssertEqual(ProductShortcut.openURL(for: p)?.path, "")
    }

    private func product(privacy: String?) -> ProductConfig {
        ProductConfig(
            id: "scalvs", name: "SCALVS.ai", tagline: "Scalable vision.",
            clientId: "scalvs", home: URL(string: "https://scalvs.app")!,
            privacyURL: privacy.flatMap { URL(string: $0) }
        )
    }

    func testPrivacyTitleNamesTheProduct() {
        XCTAssertEqual(ProductShortcut.privacyTitle(for: product(privacy: nil)), "Open SCALVS.ai Privacy Policy")
    }

    func testOpensThePrivacyPolicyOverHTTPS() {
        XCTAssertEqual(
            ProductShortcut.privacyPolicyURL(for: product(privacy: "https://scalvs.app/privacy")),
            URL(string: "https://scalvs.app/privacy")
        )
    }

    func testNoPrivacyPolicyWhenTheProductSetsNone() {
        XCTAssertNil(ProductShortcut.privacyPolicyURL(for: product(privacy: nil)))
    }

    func testRefusesAPrivacyPolicyOverPlainHTTP() {
        XCTAssertNil(ProductShortcut.privacyPolicyURL(for: product(privacy: "http://scalvs.app/privacy")))
    }

    func testRefusesAPrivacyPolicyWithCredentials() {
        XCTAssertNil(ProductShortcut.privacyPolicyURL(for: product(privacy: "https://user:secret@scalvs.app/privacy")))
    }
}
