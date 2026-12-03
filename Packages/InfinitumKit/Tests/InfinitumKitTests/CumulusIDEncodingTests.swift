import Foundation
@testable import InfinitumKit
import XCTest

/// Edge cases for the URL-safe base64 helpers and for the return check that decides whether a
/// Cumulus ID redirect belongs to the open request. Uses the same product shape as the main test file.
final class CumulusIDEncodingTests: XCTestCase {
    let scalvs = ProductConfig(
        id: "scalvs", name: "SCALVS.ai", tagline: "t", clientId: "scalvs",
        home: URL(string: "https://scalvs.app")!, mirrors: [URL(string: "https://ru.scalvs.app")!],
        issuers: [URL(string: "https://id.cumuluscloud.app")!],
        analytics: true
    )

    func testBase64URLEncodeReplacesStandardSymbolsAndDropsPadding() {
        // Standard base64 of these bytes is "+/8=": the two symbols and the padding must all change.
        XCTAssertEqual(Base64URL.encode(Data([0xfb, 0xff])), "-_8")
    }

    func testBase64URLRoundTripsEveryByteValue() throws {
        let all = Data((0...255).map { UInt8($0) })
        let text = Base64URL.encode(all)
        XCTAssertFalse(text.contains("+"))
        XCTAssertFalse(text.contains("/"))
        XCTAssertFalse(text.contains("="))
        XCTAssertEqual(try XCTUnwrap(Base64URL.decode(text)), all)
    }

    func testBase64URLDecodeAcceptsUnpaddedText() {
        XCTAssertEqual(Base64URL.decode("-_8"), Data([0xfb, 0xff]))
    }

    func testBase64URLDecodeRejectsNonBase64Text() {
        XCTAssertNil(Base64URL.decode("!!!"))
    }

    func testRandomBase64URLValuesAreURLSafeAndNonEmpty() {
        for _ in 0..<20 {
            let value = Base64URL.random(16)
            XCTAssertEqual(value.count, 22, "16 bytes encode to 22 unpadded characters")
            XCTAssertFalse(value.contains("+"))
            XCTAssertFalse(value.contains("/"))
            XCTAssertFalse(value.contains("="))
        }
    }

    func testIsReturnRejectsRedirectOnAnotherPath() {
        let req = CumulusID(product: scalvs).authorizeRequest(issuer: scalvs.issuers[0], home: scalvs.home, create: false, state: "abc")
        // The redirect is the root of scalvs.app. A code on any other path is not this request's return.
        XCTAssertFalse(CumulusID.isReturn(URL(string: "https://scalvs.app/other?code=c1&state=abc")!, for: req))
        XCTAssertTrue(CumulusID.isReturn(URL(string: "https://scalvs.app?code=c1&state=abc")!, for: req))
    }

    func testIsReturnRejectsRedirectOnAnotherPort() {
        let req = CumulusID(product: scalvs).authorizeRequest(issuer: scalvs.issuers[0], home: scalvs.home, create: false, state: "abc")
        XCTAssertFalse(CumulusID.isReturn(URL(string: "https://scalvs.app:8443/?code=c1&state=abc")!, for: req))
    }

    func testIsReturnRejectsPlainHTTPForHTTPSRedirect() {
        let req = CumulusID(product: scalvs).authorizeRequest(issuer: scalvs.issuers[0], home: scalvs.home, create: false, state: "abc")
        XCTAssertFalse(CumulusID.isReturn(URL(string: "http://scalvs.app/?code=c1&state=abc")!, for: req))
    }

    func testIsReturnMatchesSchemeAndHostCaseInsensitively() {
        // A redirect whose host or scheme arrives in another case is still this request's return.
        let req = CumulusID(product: scalvs).authorizeRequest(issuer: scalvs.issuers[0], home: scalvs.home, create: false, state: "abc")
        XCTAssertTrue(CumulusID.isReturn(URL(string: "https://Scalvs.APP/?code=c1&state=abc")!, for: req))
        XCTAssertTrue(CumulusID.isReturn(URL(string: "HTTPS://scalvs.app/?error=access_denied&state=abc")!, for: req))
    }
}
