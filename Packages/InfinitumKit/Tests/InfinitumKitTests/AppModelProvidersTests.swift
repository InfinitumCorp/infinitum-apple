import Foundation
@testable import InfinitumKit
import XCTest

/// `AppModel.offeredProviders` mirrors what Cumulus ID lists at the issuer (store rules, section 1).
/// `StubURLProtocol` (CumulusIDNetworkTests.swift) answers every request.
final class AppModelProvidersTests: XCTestCase {
    let product = ProductConfig(
        id: "scalvs", name: "SCALVS.ai", tagline: "t", clientId: "scalvs-client",
        home: URL(string: "https://scalvs.app")!, mirrors: [URL(string: "https://ru.scalvs.app")!],
        issuers: [URL(string: "https://id.cumuluscloud.app")!, URL(string: "https://ru.id.cumuluscloud.app")!],
        analytics: true
    )

    override func tearDown() {
        StubURLProtocol.reset()
        super.tearDown()
    }

    private func reply(_ url: URL, status: Int = 200, body: String) -> (HTTPURLResponse, Data) {
        (HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)!, Data(body.utf8))
    }

    @MainActor
    private func makeModel() -> AppModel {
        AppModel(product: product, bundle: Bundle(for: AppModelProvidersTests.self),
                 store: MemorySessionStore(nil), urlSession: StubURLProtocol.session())
    }

    @MainActor
    func testOffersNothingBeforeTheListIsLoaded() {
        XCTAssertEqual(makeModel().offeredProviders, [])
    }

    @MainActor
    func testRefreshKeepsOnlyTheProvidersCumulusIDLists() async {
        StubURLProtocol.install { req in self.reply(req.url!, body: #"["google","cognito"]"#) }
        let model = makeModel()

        await model.refreshProviders()

        XCTAssertEqual(model.offeredProviders, [.google])
    }

    @MainActor
    func testRefreshAsksTheIssuerAtTheSignInOrigin() async {
        StubURLProtocol.install { req in self.reply(req.url!, body: #"["apple"]"#) }
        let model = makeModel()

        await model.refreshProviders()

        XCTAssertEqual(model.offeredProviders, [.apple])
        let sent = StubURLProtocol.requests()
        XCTAssertEqual(sent.map { $0.url?.absoluteString }, ["https://id.cumuluscloud.app/api/auth/providers"])
    }

    @MainActor
    func testRefreshEmptiesTheListWhenTheServerFails() async {
        StubURLProtocol.install { req in self.reply(req.url!, body: #"["google","apple"]"#) }
        let model = makeModel()
        await model.refreshProviders()
        XCTAssertEqual(model.offeredProviders, [.google, .apple])

        StubURLProtocol.install { req in self.reply(req.url!, status: 503, body: #"["google","apple"]"#) }
        await model.refreshProviders()

        XCTAssertEqual(model.offeredProviders, [], "a failed refresh must not keep stale choices")
    }
}
