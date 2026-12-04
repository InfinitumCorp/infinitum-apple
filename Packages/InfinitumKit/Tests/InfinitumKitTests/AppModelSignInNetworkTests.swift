import Foundation
@testable import InfinitumKit
import XCTest

/// `AppModel.signIn` probes the issuers through the injected `URLSession`, starts the embedded
/// sign-in, and the callback exchanges the code through the same session. The product uses
/// embedded sign-in, so no system browser opens. `StubURLProtocol` (CumulusIDNetworkTests.swift)
/// answers every request.
final class AppModelSignInNetworkTests: XCTestCase {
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

    private func reply(_ url: URL, status: Int, body: String = "") -> (HTTPURLResponse, Data) {
        (HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)!, Data(body.utf8))
    }

    /// Uses the system browser sign-in but has no return scheme, so `begin` must refuse before it
    /// opens any browser session.
    let systemNoSchemeProduct = ProductConfig(
        id: "veil", name: "VEIL", tagline: "t", clientId: "veil-client",
        home: URL(string: "https://veil.example")!, mirrors: [],
        issuers: [URL(string: "https://id.cumuluscloud.app")!],
        signIn: .system, callbackScheme: nil, analytics: false
    )

    @MainActor
    private func makeModel(_ store: MemorySessionStore, product: ProductConfig? = nil) -> AppModel {
        AppModel(product: product ?? self.product, bundle: Bundle(for: AppModelSignInNetworkTests.self),
                 store: store, urlSession: StubURLProtocol.session())
    }

    /// `signIn` and `handleCallback` run in a Task, so wait until the model has moved on.
    @MainActor
    private func waitUntil(_ done: () -> Bool) async {
        for _ in 0..<1000 where !done() {
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
    }

    @MainActor
    func testSignInProbesMainIssuerAndUsesItWhenItAnswers() async {
        StubURLProtocol.install { req in self.reply(req.url!, status: 200) }
        let model = makeModel(MemorySessionStore(nil))

        model.signIn(create: false)
        await waitUntil { model.embeddedAuth != nil }

        XCTAssertEqual(model.embeddedAuth?.issuer, product.issuers[0])
        let sent = StubURLProtocol.requests()
        XCTAssertEqual(sent.map { $0.url?.host }, ["id.cumuluscloud.app"], "only the main issuer is probed")
        XCTAssertEqual(sent.first?.httpMethod, "HEAD")
        XCTAssertEqual(model.embeddedAuth?.create, false)
        XCTAssertTrue(model.busy, "the sign-in stays busy until the callback")
    }

    @MainActor
    func testSignInFallsBackToMirrorWhenMainIssuerDoesNotAnswer() async {
        StubURLProtocol.install { _ in throw URLError(.timedOut) }
        let model = makeModel(MemorySessionStore(nil))

        model.signIn(create: false)
        await waitUntil { model.embeddedAuth != nil }

        XCTAssertEqual(model.embeddedAuth?.issuer, product.issuers[1], "the last issuer is the fallback")
        XCTAssertEqual(StubURLProtocol.requests().map { $0.url?.host }, ["id.cumuluscloud.app"],
                       "the fallback is never probed")
    }

    @MainActor
    func testSignInWithCreateAsksCumulusIDToCreate() async {
        StubURLProtocol.install { req in self.reply(req.url!, status: 200) }
        let model = makeModel(MemorySessionStore(nil))

        model.signIn(create: true)
        await waitUntil { model.embeddedAuth != nil }

        XCTAssertEqual(model.embeddedAuth?.create, true)
        let items = URLComponents(url: model.embeddedAuth!.url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        XCTAssertTrue(items.contains(URLQueryItem(name: "prompt", value: "create")))
    }

    @MainActor
    func testSystemSignInWithoutReturnAddressRefusesBeforeOpeningBrowser() async {
        StubURLProtocol.install { req in self.reply(req.url!, status: 200) }
        let store = MemorySessionStore(nil)
        let model = makeModel(store, product: systemNoSchemeProduct)

        model.signIn(create: false)
        await waitUntil { model.note != nil }

        XCTAssertEqual(model.note, "This app has no sign-in return address.")
        XCTAssertFalse(model.busy, "a refused sign-in is not left busy")
        XCTAssertNil(model.embeddedAuth, "the system path never shows the embedded sheet")
        XCTAssertNil(model.session)
        XCTAssertNil(store.current)
        XCTAssertTrue(StubURLProtocol.requests().isEmpty,
                      "this product has one issuer, so it is used without a probe, as the issuer rule says")
    }

    @MainActor
    func testSignInThenCallbackSignsInThroughInjectedSession() async {
        let store = MemorySessionStore(nil)
        StubURLProtocol.install { req in
            if req.httpMethod == "HEAD" { return self.reply(req.url!, status: 200) }
            let body = try JSONSerialization.jsonObject(with: StubURLProtocol.body(of: req)) as? [String: Any]
            XCTAssertEqual(body?["code"] as? String, "code-9")
            return self.reply(req.url!, status: 200,
                              body: #"{"access_token":"tok-e2e","expires_in":3600,"profile":{"username":"carol"}}"#)
        }
        let model = makeModel(store)

        model.signIn(create: false)
        await waitUntil { model.embeddedAuth != nil }
        guard let state = model.embeddedAuth?.state else {
            return XCTFail("signIn should set the embedded sign-in request")
        }
        var c = URLComponents(string: "https://scalvs.app/")!
        c.queryItems = [URLQueryItem(name: "state", value: state), URLQueryItem(name: "code", value: "code-9")]
        model.handleCallback(c.url!)
        await waitUntil { model.session != nil }

        XCTAssertEqual(model.session?.token, "tok-e2e")
        XCTAssertEqual(model.session?.displayName, "carol")
        XCTAssertEqual(store.current?.token, "tok-e2e")
        XCTAssertNil(model.embeddedAuth, "the sign-in sheet closes once the code is back")
        XCTAssertFalse(model.busy)
        XCTAssertEqual(StubURLProtocol.requests().map { $0.httpMethod }, ["HEAD", "POST"])
    }
}
