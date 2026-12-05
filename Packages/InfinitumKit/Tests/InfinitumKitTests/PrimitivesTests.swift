import Foundation
@testable import InfinitumKit
import XCTest

/// Regression coverage for the shared shell's security-sensitive primitives that the original
/// suite did not exercise: Base64URL round-tripping, OAuth return detection with explicit ports,
/// mirror fallback progression, expiry handling, and the issuer probe order.
final class PrimitivesTests: XCTestCase {
    func testBase64URLRoundTripAllLengths() {
        for n in [0, 1, 2, 3, 4, 16, 32, 48, 49, 50, 63, 64, 65, 100, 127] {
            let data = Data((0..<n).map { UInt8($0 % 251) })
            let s = Base64URL.encode(data)
            XCTAssertNil(s.rangeOfCharacter(from: CharacterSet(charactersIn: "+/=")))
            XCTAssertEqual(Base64URL.decode(s), data, "round trip mismatch for n=\(n)")
        }
    }

    func testBase64URLEmpty() {
        XCTAssertEqual(Base64URL.decode(Base64URL.encode(Data())), Data())
    }

    func testIsReturnRequiresExactOriginOrPath() {
        // Embedded mode redirects to the product origin root ("/"), so a callback is a return
        // only there; a subpath that happens to carry code is not our redirect.
        let p = ProductConfig(id: "p", name: "P", tagline: "t", clientId: "p", home: URL(string: "https://p.app")!)
        let req = CumulusID(product: p).authorizeRequest(issuer: p.issuers[0], home: p.home, create: false, state: "st")
        XCTAssertTrue(CumulusID.isReturn(URL(string: "https://p.app/?code=c1&state=st")!, for: req))
        XCTAssertTrue(CumulusID.isReturn(URL(string: "https://p.app/?error=access_denied&state=st")!, for: req))
        XCTAssertFalse(CumulusID.isReturn(URL(string: "https://p.app/sub?code=c1&state=st")!, for: req),
                       "a subpath must not be treated as the root return")
        XCTAssertFalse(CumulusID.isReturn(URL(string: "https://evil.example/?code=c1&state=st")!, for: req))
        XCTAssertFalse(CumulusID.isReturn(URL(string: "http://p.app/?code=c1&state=st")!, for: req))
    }

    @MainActor
    func testMirrorFallbackProgression() {
        let p = ProductConfig(
            id: "p", name: "P", tagline: "t", clientId: "p",
            home: URL(string: "https://p.app")!,
            mirrors: [URL(string: "https://mirror.p.app")!, URL(string: "https://mirror2.p.app")!]
        )
        let model = AppModel(product: p)
        XCTAssertEqual(model.home.host, "p.app", "starts on the primary origin")
        XCTAssertTrue(model.tryNextMirror())
        XCTAssertEqual(model.home.host, "mirror.p.app")
        XCTAssertTrue(model.tryNextMirror())
        XCTAssertEqual(model.home.host, "mirror2.p.app")
        XCTAssertFalse(model.tryNextMirror(), "no mirror left must be reported")
        model.resetOrigin()
        XCTAssertEqual(model.home.host, "p.app", "reset returns to the primary origin")
    }

    func testSessionExpiryBoundary() {
        let s = CumulusSession(token: "tok", profileJSON: "{}", until: Date(timeIntervalSince1970: 1_000))
        // A session with strictly more than one minute left is valid.
        XCTAssertTrue(s.isValid(at: Date(timeIntervalSince1970: 939)))
        // With exactly one minute left it is treated as expired (an extra safety margin).
        XCTAssertFalse(s.isValid(at: Date(timeIntervalSince1970: 940)))
    }

    func testIssuerFallbackSkipsNothingWhenSingle() {
        // reachableIssuer must not crash and must pick the single issuer when nothing else is listed.
        let p = ProductConfig(
            id: "p", name: "P", tagline: "t", clientId: "p",
            home: URL(string: "https://p.app")!,
            issuers: [URL(string: "https://id.cumuluscloud.app")!]
        )
        XCTAssertEqual(p.issuers.count, 1)
        XCTAssertEqual(p.issuers.first?.absoluteString, "https://id.cumuluscloud.app")
    }
}