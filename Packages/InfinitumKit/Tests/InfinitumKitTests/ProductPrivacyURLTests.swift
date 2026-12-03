import Foundation
@testable import InfinitumKit
import XCTest

/// `ProductConfig.privacyURL` feeds the in-app privacy policy link (store rules, section 3).
/// It is optional and https-only, so a missing or unsafe value hides the link instead of breaking it.
final class ProductPrivacyURLTests: XCTestCase {
    private func decode(_ extra: String) throws -> ProductConfig {
        let json = #"{"id":"x","name":"X","tagline":"t","clientId":"x","home":"https://x.example"\#(extra)}"#
        return try ProductConfig.decode(Data(json.utf8))
    }

    func testPrivacyURLIsNilWhenTheKeyIsMissing() throws {
        XCTAssertNil(try decode("").privacyURL)
    }

    func testPrivacyURLKeepsAnHttpsAddress() throws {
        let p = try decode(#","privacyURL":"https://x.example/privacy""#)
        XCTAssertEqual(p.privacyURL, URL(string: "https://x.example/privacy"))
    }

    func testPrivacyURLDropsPlainHttp() throws {
        XCTAssertNil(try decode(#","privacyURL":"http://x.example/privacy""#).privacyURL)
    }

    func testPrivacyURLDropsOtherSchemes() throws {
        XCTAssertNil(try decode(#","privacyURL":"javascript:alert(1)""#).privacyURL)
        XCTAssertNil(try decode(#","privacyURL":"file:///etc/passwd""#).privacyURL)
    }

    func testPrivacyURLDropsAHostlessHttpsValue() throws {
        XCTAssertNil(try decode(#","privacyURL":"https:""#).privacyURL)
    }

    func testInitDefaultsPrivacyURLToNil() {
        let p = ProductConfig(id: "x", name: "X", tagline: "t", clientId: "x", home: URL(string: "https://x.example")!)
        XCTAssertNil(p.privacyURL)
    }

    func testInitKeepsHttpsPrivacyURLAndDropsHttp() {
        let home = URL(string: "https://x.example")!
        let kept = ProductConfig(id: "x", name: "X", tagline: "t", clientId: "x", home: home,
                                 privacyURL: URL(string: "https://x.example/privacy"))
        let dropped = ProductConfig(id: "x", name: "X", tagline: "t", clientId: "x", home: home,
                                    privacyURL: URL(string: "http://x.example/privacy"))
        XCTAssertEqual(kept.privacyURL, URL(string: "https://x.example/privacy"))
        XCTAssertNil(dropped.privacyURL)
    }

    /// The bundled products have no privacy URL yet, so no in-app link appears in any of them.
    func testBundledProductsHaveNoPrivacyURLYet() throws {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let apps = root.appendingPathComponent("Apps")
        let dirs = try FileManager.default.contentsOfDirectory(at: apps, includingPropertiesForKeys: nil)
        var checked = 0
        for dir in dirs {
            let file = dir.appendingPathComponent("Product.json")
            guard FileManager.default.fileExists(atPath: file.path) else { continue }
            let p = try ProductConfig.decode(Data(contentsOf: file))
            XCTAssertNil(p.privacyURL, "\(dir.lastPathComponent) has a privacy URL; confirm it is the product's real page")
            checked += 1
        }
        XCTAssertGreaterThan(checked, 0)
    }
}
