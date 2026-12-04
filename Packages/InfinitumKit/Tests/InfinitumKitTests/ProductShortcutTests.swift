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
}
