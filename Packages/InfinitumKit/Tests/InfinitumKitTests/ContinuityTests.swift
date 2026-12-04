import XCTest
@testable import InfinitumKit

final class ContinuityTests: XCTestCase {
    private let product = ProductConfig(
        id: "scalvs", name: "SCALVS.ai", tagline: "Build agents.", clientId: "scalvs",
        home: URL(string: "https://scalvs.app")!,
        mirrors: [URL(string: "https://ru.scalvs.app")!],
        inAppHosts: ["www.scalvs.app"]
    )

    func testActivityTypeIsPerProduct() {
        XCTAssertEqual(Continuity.activityType(for: product), "app.infinitum.scalvs.browse")
    }

    func testProductPageIsShareable() {
        let url = URL(string: "https://scalvs.app/agents/42")!
        XCTAssertEqual(Continuity.shareableURL(url, product: product), url)
    }

    func testMirrorAndInAppHostsAreShareable() {
        XCTAssertNotNil(Continuity.shareableURL(URL(string: "https://ru.scalvs.app/")!, product: product))
        XCTAssertNotNil(Continuity.shareableURL(URL(string: "https://www.scalvs.app/pricing")!, product: product))
    }

    func testQueryAndFragmentAreDropped() {
        let url = URL(string: "https://scalvs.app/agents?session=abc&q=1#cid_handoff=secret")!
        XCTAssertEqual(Continuity.shareableURL(url, product: product), URL(string: "https://scalvs.app/agents"))
    }

    func testPlainHTTPIsNotShareable() {
        XCTAssertNil(Continuity.shareableURL(URL(string: "http://scalvs.app/")!, product: product))
    }

    func testOtherHostsAreNotShareable() {
        XCTAssertNil(Continuity.shareableURL(URL(string: "https://example.com/")!, product: product))
        XCTAssertNil(Continuity.shareableURL(URL(string: "https://id.cumuluscloud.app/")!, product: product))
    }

    func testUserInfoIsNotShareable() {
        XCTAssertNil(Continuity.shareableURL(URL(string: "https://user:pw@scalvs.app/")!, product: product))
    }

    func testSignInAndAccountPathsStayOnDevice() {
        let private_ = [
            "https://scalvs.app/login", "https://scalvs.app/SIGNIN/x", "https://scalvs.app/auth/callback",
            "https://scalvs.app/account/delete", "https://scalvs.app/settings", "https://scalvs.app/api/keys",
            "https://scalvs.app/cid/return",
        ]
        for raw in private_ {
            XCTAssertNil(Continuity.shareableURL(URL(string: raw)!, product: product), raw)
        }
    }

    func testPathThatmerelyContainsAPrivateWordIsShareable() {
        let url = URL(string: "https://scalvs.app/blog/login-tips")!
        XCTAssertEqual(Continuity.shareableURL(url, product: product), url)
    }

    func testSpotlightEntryUsesOnlyPublicProductInfo() {
        let entry = SpotlightEntry(product: product)
        XCTAssertEqual(entry.uniqueIdentifier, "app.infinitum.scalvs")
        XCTAssertEqual(entry.domainIdentifier, "app.infinitum.scalvs")
        XCTAssertEqual(entry.title, "SCALVS.ai")
        XCTAssertEqual(entry.contentDescription, "Build agents.")
        XCTAssertEqual(entry.contentURL, URL(string: "https://scalvs.app"))
        XCTAssertEqual(entry.keywords, ["Infinitum", "SCALVS.ai", "scalvs"])
    }

    func testShareLinkIsTheCurrentPageWhenItIsPublic() {
        let url = URL(string: "https://scalvs.app/agents?session=abc")!
        XCTAssertEqual(Continuity.shareLink(current: url, product: product), URL(string: "https://scalvs.app/agents"))
    }

    func testShareLinkFallsBackToTheHomePageForAPrivatePage() {
        let account = URL(string: "https://scalvs.app/account/billing")!
        XCTAssertEqual(Continuity.shareLink(current: account, product: product), URL(string: "https://scalvs.app"))
    }

    func testShareLinkFallsBackToTheHomePageWhenThereIsNoPage() {
        XCTAssertEqual(Continuity.shareLink(current: nil, product: product), URL(string: "https://scalvs.app"))
    }

    func testShareLinkNeverCarriesCredentials() {
        let url = URL(string: "https://user:secret@scalvs.app/agents")!
        let link = Continuity.shareLink(current: url, product: product)
        XCTAssertNil(link.user)
        XCTAssertNil(link.password)
    }
}
