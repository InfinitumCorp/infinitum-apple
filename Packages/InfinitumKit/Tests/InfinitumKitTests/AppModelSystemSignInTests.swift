import AuthenticationServices
import Foundation
@testable import InfinitumKit
import XCTest

/// `AppModel.finishSystem` takes the outcome of the system sign-in sheet: a callback URL, a
/// cancel, or an error. The sheet itself needs a window, so these tests call `finishSystem`
/// directly after `expect(_:)`. `StubURLProtocol` (CumulusIDNetworkTests.swift) answers the token request.
final class AppModelSystemSignInTests: XCTestCase {
    let product = ProductConfig(
        id: "scalvs", name: "SCALVS.ai", tagline: "t", clientId: "scalvs-client",
        home: URL(string: "https://scalvs.app")!, mirrors: [URL(string: "https://ru.scalvs.app")!],
        issuers: [URL(string: "https://id.cumuluscloud.app")!, URL(string: "https://ru.id.cumuluscloud.app")!],
        signIn: .system, callbackScheme: "scalvs", analytics: true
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
        var c = URLComponents(string: "scalvs://auth")!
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
        AppModel(product: product, bundle: Bundle(for: AppModelSystemSignInTests.self),
                 store: store, urlSession: StubURLProtocol.session())
    }

    /// The exchange runs in a Task, so wait until the model has moved on.
    @MainActor
    private func waitUntil(_ done: () -> Bool) async {
        for _ in 0..<1000 where !done() {
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
    }

    @MainActor
    func testCallbackFromSystemSheetExchangesCodeAndStoresSession() async {
        let store = MemorySessionStore(nil)
        StubURLProtocol.install { req in
            self.reply(req.url!, status: 200, body: #"{"access_token":"tok-sys","expires_in":3600}"#)
        }
        let model = makeModel(store)
        model.expect(request())
        model.finishSystem(url: callback(), error: nil)
        await waitUntil { model.session != nil }

        XCTAssertEqual(model.session?.token, "tok-sys")
        XCTAssertEqual(store.current?.token, "tok-sys")
        XCTAssertFalse(model.busy)
        XCTAssertNil(model.note)
    }

    @MainActor
    func testCancelledSheetClearsBusyAndSendsNothingLater() {
        let store = MemorySessionStore(nil)
        StubURLProtocol.install { req in self.reply(req.url!, status: 200, body: #"{"access_token":"tok"}"#) }
        let model = makeModel(store)
        model.expect(request())

        model.finishSystem(url: nil, error: ASWebAuthenticationSessionError(.canceledLogin))
        // The request was dropped on cancel, so a late callback must not be exchanged.
        model.handleCallback(callback())

        XCTAssertNil(model.session)
        XCTAssertNil(store.current)
        XCTAssertNil(model.note, "a cancel is not an error to show")
        XCTAssertFalse(model.busy)
        XCTAssertTrue(StubURLProtocol.requests().isEmpty)
    }

    @MainActor
    func testSheetErrorShowsItsTextAndClearsBusy() {
        let store = MemorySessionStore(nil)
        let model = makeModel(store)
        model.expect(request())

        model.finishSystem(url: nil, error: NSError(domain: "test", code: 1,
                                                    userInfo: [NSLocalizedDescriptionKey: "Browser unavailable."]))

        XCTAssertEqual(model.note, "Browser unavailable.")
        XCTAssertFalse(model.busy)
        XCTAssertNil(model.session)
        XCTAssertNil(store.current)
    }

    @MainActor
    func testSheetEndingWithNoURLAndNoErrorSaysCancelled() {
        let store = MemorySessionStore(nil)
        let model = makeModel(store)
        model.expect(request())

        model.finishSystem(url: nil, error: nil)

        XCTAssertEqual(model.note, "Sign-in was cancelled.")
        XCTAssertFalse(model.busy)
    }

    @MainActor
    func testCallbackWithWrongStateFromSheetSendsNothing() {
        let store = MemorySessionStore(nil)
        StubURLProtocol.install { req in self.reply(req.url!, status: 200, body: "{}") }
        let model = makeModel(store)
        model.expect(request())

        model.finishSystem(url: callback(state: "forged"), error: nil)

        XCTAssertNil(model.session)
        XCTAssertEqual(model.note, CumulusIDError.mismatch.errorDescription)
        XCTAssertTrue(StubURLProtocol.requests().isEmpty)
    }
}
