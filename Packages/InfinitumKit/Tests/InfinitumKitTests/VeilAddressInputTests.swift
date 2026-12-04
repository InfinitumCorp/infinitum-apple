@testable import InfinitumKit
import XCTest

final class VeilAddressInputTests: XCTestCase {
    func testEmptyAndWhitespaceAreEmpty() {
        XCTAssertEqual(VeilAddressInput.resolve(""), .empty)
        XCTAssertEqual(VeilAddressInput.resolve("   \n"), .empty)
    }

    func testHttpsURLIsLoadedAsIs() {
        XCTAssertEqual(
            VeilAddressInput.resolve("https://example.org/a?b=1"),
            .navigate(URL(string: "https://example.org/a?b=1")!)
        )
    }

    func testBareHostGetsHTTPS() {
        XCTAssertEqual(
            VeilAddressInput.resolve("  example.com/docs "),
            .navigate(URL(string: "https://example.com/docs")!)
        )
    }

    func testDangerousSchemesAreBlocked() {
        XCTAssertEqual(VeilAddressInput.resolve("file:///etc/hosts"), .blocked(scheme: "file"))
        XCTAssertEqual(VeilAddressInput.resolve("javascript:alert(1)"), .blocked(scheme: "javascript"))
        XCTAssertEqual(VeilAddressInput.resolve("DATA:text/html,hi"), .blocked(scheme: "data"))
    }

    func testHostWithPortIsNotAScheme() {
        XCTAssertNil(VeilAddressInput.explicitScheme(in: "localhost:8080"))
        XCTAssertNil(VeilAddressInput.explicitScheme(in: "example.com:443/path"))
    }

    func testFreeTextBecomesEncodedSearch() {
        let result = VeilAddressInput.resolve("tor browser & vpn")
        XCTAssertEqual(
            result,
            .navigate(URL(string: VeilAddressInput.searchTemplate + "tor%20browser%20%26%20vpn")!)
        )
    }

    func testSingleWordIsSearchNotHost() {
        XCTAssertEqual(
            VeilAddressInput.resolve("weather"),
            .navigate(URL(string: VeilAddressInput.searchTemplate + "weather")!)
        )
    }
}
