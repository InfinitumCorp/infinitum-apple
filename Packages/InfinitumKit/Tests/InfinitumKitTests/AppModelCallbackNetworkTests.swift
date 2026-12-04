import Foundation
@testable import InfinitumKit
import XCTest

/// `AppModel.handleCallback` exchanges the code through the injected `URLSession`. The sign-in
/// request is set with `expect(_:)`, so the issuer probe and the browser are not involved.
/// `StubURLProtocol` (CumulusIDNetworkTests.swift) answers the token request.
final class AppModelCallbackNetworkTests: XCTestCase {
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

    private func request(state: String = "state-1") -> AuthRequest {
        CumulusID(product: product).authorizeRequest(issuer: product.issuers[0], home: product.home, create: false,
                                                     pkce: PKCE(verifier: "verifier-for-tests"), state: state)
    }

    private func callback(code: String? = "code-123", state: String = "state-1") -> URL {
        var c = URLComponents(string: "https://scalvs.app/")!
        var items = [URLQueryItem(name: "state", value: state)]
        if let code { items.append(URLQueryItem(name: "code", value: code)) }
        c.queryItems = items
        return c.url!
    }

    private func reply(_ url: URL, status: Int, body: String) -> (HTTPURLResponse, Data) {
        (HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)!, Data(body.utf8))
    }

    @MainActor
    private func makeModel(_ store: MemorySessionStore) -> AppModel {
        AppModel(product: product, bundle: Bundle(for: AppModelCallbackNetworkTests.self),
                 store: store, urlSession: StubURLProtocol.session())
    }

    /// `handleCallback` runs its exchange in a Task, so wait until the model has moved on.
    @MainActor
    private func waitUntil(_ done: () -> Bool) async {
        for _ in 0..<1000 where !done() {
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
    }

    @MainActor
    func testCallbackExchangesCodeAndStoresSession() async {
        let store = MemorySessionStore(nil)
        StubURLProtocol.install { req in
            let body = try JSONSerialization.jsonObject(with: StubURLProtocol.body(of: req)) as? [String: Any]
            XCTAssertEqual(body?["code"] as? String, "code-123")
            return self.reply(req.url!, status: 200,
                              body: #"{"access_token":"tok-new","expires_in":3600,"profile":{"email":"b@example.com"}}"#)
        }
        let model = makeModel(store)
        model.expect(request())

        model.handleCallback(callback())
        await waitUntil { model.session != nil }

        XCTAssertEqual(model.session?.token, "tok-new")
        XCTAssertEqual(model.session?.displayName, "b@example.com")
        XCTAssertEqual(store.current?.token, "tok-new", "the session is saved to the store")
        XCTAssertNil(model.note)
        XCTAssertEqual(StubURLProtocol.requests().map { $0.url?.absoluteString },
                       ["https://id.cumuluscloud.app/api/id/token"])
    }

    @MainActor
    func testCallbackWithWrongStateSendsNothingAndSetsNote() {
        let store = MemorySessionStore(nil)
        StubURLProtocol.install { req in self.reply(req.url!, status: 200, body: "{}") }
        let model = makeModel(store)
        model.expect(request())

        model.handleCallback(callback(state: "forged"))

        XCTAssertNil(model.session)
        XCTAssertNil(store.current)
        XCTAssertEqual(model.note, CumulusIDError.mismatch.errorDescription)
        XCTAssertTrue(StubURLProtocol.requests().isEmpty, "a mismatched state must never reach the token endpoint")
    }

    @MainActor
    func testCallbackAfterMismatchIsIgnoredBecausePendingIsCleared() {
        let store = MemorySessionStore(nil)
        StubURLProtocol.install { req in self.reply(req.url!, status: 200, body: #"{"access_token":"tok"}"#) }
        let model = makeModel(store)
        model.expect(request())

        model.handleCallback(callback(state: "forged"))
        model.handleCallback(callback(state: "state-1"))

        XCTAssertNil(model.session, "the request is used up by the first callback")
        XCTAssertTrue(StubURLProtocol.requests().isEmpty)
    }

    @MainActor
    func testRefusedExchangeLeavesNoSessionAndSaysWhy() async {
        let store = MemorySessionStore(nil)
        StubURLProtocol.install { req in self.reply(req.url!, status: 400, body: #"{"error":"code expired"}"#) }
        let model = makeModel(store)
        model.expect(request())

        model.handleCallback(callback())
        await waitUntil { model.note != nil }

        XCTAssertNil(model.session)
        XCTAssertNil(store.current)
        XCTAssertEqual(model.note, "Sign-in failed: code expired")
        XCTAssertFalse(model.busy)
    }
}
