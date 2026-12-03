import Foundation
@testable import InfinitumKit
import XCTest

/// `ProductConfig.accountDeletionURL` feeds the in-app "Request Account Deletion" menu item
/// (store rules, section 2). It is optional and https-only, so a missing or unsafe value hides
/// the item instead of opening something unsafe.
final class ProductAccountDeletionURLTests: XCTestCase {
    private func decode(_ extra: String) throws -> ProductConfig {
        let json = #"{"id":"x","name":"X","tagline":"t","clientId":"x","home":"https://x.example"\#(extra)}"#
        return try ProductConfig.decode(Data(json.utf8))
    }

    func testDeletionURLIsNilWhenTheKeyIsMissing() throws {
        XCTAssertNil(try decode("").accountDeletionURL)
    }

    func testDeletionURLKeepsAnHttpsAddress() throws {
        let p = try decode(#","accountDeletionURL":"https://x.example/account/delete""#)
        XCTAssertEqual(p.accountDeletionURL, URL(string: "https://x.example/account/delete"))
    }

    func testDeletionURLDropsPlainHttp() throws {
        XCTAssertNil(try decode(#","accountDeletionURL":"http://x.example/account/delete""#).accountDeletionURL)
    }

    func testDeletionURLDropsOtherSchemes() throws {
        XCTAssertNil(try decode(#","accountDeletionURL":"javascript:alert(1)""#).accountDeletionURL)
        XCTAssertNil(try decode(#","accountDeletionURL":"file:///etc/passwd""#).accountDeletionURL)
    }

    func testDeletionURLDropsAHostlessHttpsValue() throws {
        XCTAssertNil(try decode(#","accountDeletionURL":"https:""#).accountDeletionURL)
    }

    func testDeletionURLIsIndependentOfPrivacyURL() throws {
        let p = try decode(#","privacyURL":"https://x.example/privacy""#)
        XCTAssertEqual(p.privacyURL, URL(string: "https://x.example/privacy"))
        XCTAssertNil(p.accountDeletionURL)
    }

    func testInitDefaultsDeletionURLToNil() {
        let p = ProductConfig(id: "x", name: "X", tagline: "t", clientId: "x", home: URL(string: "https://x.example")!)
        XCTAssertNil(p.accountDeletionURL)
    }

    func testInitKeepsHttpsDeletionURLAndDropsHttp() {
        let home = URL(string: "https://x.example")!
        let kept = ProductConfig(id: "x", name: "X", tagline: "t", clientId: "x", home: home,
                                 accountDeletionURL: URL(string: "https://x.example/account/delete"))
        let dropped = ProductConfig(id: "x", name: "X", tagline: "t", clientId: "x", home: home,
                                    accountDeletionURL: URL(string: "http://x.example/account/delete"))
        XCTAssertEqual(kept.accountDeletionURL, URL(string: "https://x.example/account/delete"))
        XCTAssertNil(dropped.accountDeletionURL)
    }

    /// No bundled product has a deletion page yet, so the menu item appears in none of them.
    func testBundledProductsHaveNoDeletionURLYet() throws {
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
            XCTAssertNil(p.accountDeletionURL, "\(dir.lastPathComponent) has a deletion URL; confirm it is the product's real page")
            checked += 1
        }
        XCTAssertGreaterThan(checked, 0)
    }
}
