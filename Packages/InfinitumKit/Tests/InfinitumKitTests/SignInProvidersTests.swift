import Foundation
@testable import InfinitumKit
import XCTest

/// `CumulusID.providers` shows only the Google and Apple choices that Cumulus ID lists (store rules, section 1).
final class SignInProvidersTests: XCTestCase {
    let cid = CumulusID(product: ProductConfig(
        id: "scalvs", name: "SCALVS.ai", tagline: "t", clientId: "scalvs-client",
        home: URL(string: "https://scalvs.app")!, mirrors: [URL(string: "https://ru.scalvs.app")!],
        issuers: [URL(string: "https://id.cumuluscloud.app")!, URL(string: "https://ru.id.cumuluscloud.app")!],
        analytics: true
    ))

    override func tearDown() {
        StubURLProtocol.reset()
        super.tearDown()
    }

    private func respond(_ request: URLRequest, status: Int = 200, body: String) -> (HTTPURLResponse, Data) {
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)!
        return (response, Data(body.utf8))
    }

    func testProvidersKeepsOnlyKnownNamesTheServerLists() async {
        StubURLProtocol.install { request in self.respond(request, body: #"["google","amazon","apple"]"#) }

        let offered = await cid.providers(issuer: cid.product.issuers[0], session: StubURLProtocol.session())

        XCTAssertEqual(offered, [.google, .apple])
    }

    func testProvidersRequestsTheIssuerOriginWithoutCredentials() async {
        StubURLProtocol.install { request in self.respond(request, body: "[]") }

        _ = await cid.providers(issuer: cid.product.issuers[1], session: StubURLProtocol.session())

        let sent = StubURLProtocol.requests()
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(sent.first?.httpMethod, "GET")
        XCTAssertEqual(sent.first?.url?.absoluteString, "https://ru.id.cumuluscloud.app/api/auth/providers")
        XCTAssertNil(sent.first?.value(forHTTPHeaderField: "authorization"))
    }

    func testProvidersAcceptsObjectWithProvidersList() async {
        StubURLProtocol.install { request in self.respond(request, body: #"{"providers":["apple"]}"#) }

        let offered = await cid.providers(issuer: cid.product.issuers[0], session: StubURLProtocol.session())

        XCTAssertEqual(offered, [.apple])
    }

    /// Store rules, section 0: Amazon Cognito is not a sign-in path. Even if a server still lists it,
    /// the app must not offer it, so only the Cumulus ID providers can come back.
    func testProvidersNeverOffersAmazonCognito() async {
        StubURLProtocol.install { request in
            self.respond(request, body: #"["cognito","amazoncognito","google","apple"]"#)
        }

        let offered = await cid.providers(issuer: cid.product.issuers[0], session: StubURLProtocol.session())

        XCTAssertEqual(offered, [.google, .apple])
        XCTAssertFalse(SignInProvider.allCases.map(\.rawValue).contains { $0.contains("cognito") })
    }

    func testProvidersMatchesNamesWhateverTheirCase() async {
        StubURLProtocol.install { request in self.respond(request, body: #"["Google","APPLE"]"#) }

        let offered = await cid.providers(issuer: cid.product.issuers[0], session: StubURLProtocol.session())

        XCTAssertEqual(offered, [.google, .apple])
    }

    func testProvidersEmptyWhenServerListsNone() async {
        StubURLProtocol.install { request in self.respond(request, body: "[]") }

        let offered = await cid.providers(issuer: cid.product.issuers[0], session: StubURLProtocol.session())

        XCTAssertEqual(offered, [])
    }

    func testProvidersEmptyOnServerError() async {
        StubURLProtocol.install { request in self.respond(request, status: 503, body: #"["google","apple"]"#) }

        let offered = await cid.providers(issuer: cid.product.issuers[0], session: StubURLProtocol.session())

        XCTAssertEqual(offered, [])
    }

    func testProvidersEmptyWhenBodyIsNotAList() async {
        StubURLProtocol.install { request in self.respond(request, body: #""google""#) }

        let offered = await cid.providers(issuer: cid.product.issuers[0], session: StubURLProtocol.session())

        XCTAssertEqual(offered, [])
    }

    func testProvidersEmptyWhenNetworkFails() async {
        // No handler installed: the stub fails the request, as an unreachable server would.
        StubURLProtocol.reset()

        let offered = await cid.providers(issuer: cid.product.issuers[0], session: StubURLProtocol.session())

        XCTAssertEqual(offered, [])
    }
}
