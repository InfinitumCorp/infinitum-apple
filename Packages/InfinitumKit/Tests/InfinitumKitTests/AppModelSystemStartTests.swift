import Foundation
@testable import InfinitumKit
import XCTest

/// A stand-in for the system sign-in sheet. It records start and cancel, and returns the start result it was given.
final class FakeSystemSheet: SystemSignInSheet {
    let startResult: Bool
    private(set) var started = false
    private(set) var cancelled = false

    init(startResult: Bool) {
        self.startResult = startResult
    }

    func start() -> Bool {
        started = true
        return startResult
    }

    func cancel() {
        cancelled = true
    }
}

/// `AppModel.begin` with system sign-in: the sheet gets the authorize URL and the product's return
/// scheme, a failed start is reported, cancel stops the sheet, and the sheet's outcome reaches
/// `finishSystem`. `makeSystemSheet` replaces the real `ASWebAuthenticationSession`, so no browser
/// opens. `StubURLProtocol` (CumulusIDNetworkTests.swift) answers the issuer probe and the token request.
final class AppModelSystemStartTests: XCTestCase {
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

    private func reply(_ url: URL, status: Int, body: String = "") -> (HTTPURLResponse, Data) {
        (HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)!, Data(body.utf8))
    }

    @MainActor
    private func makeModel(_ store: MemorySessionStore) -> AppModel {
        AppModel(product: product, bundle: Bundle(for: AppModelSystemStartTests.self),
                 store: store, urlSession: StubURLProtocol.session())
    }

    /// `signIn` runs in a Task, so wait until the model has opened the sheet or moved on.
    @MainActor
    private func waitUntil(_ done: () -> Bool) async {
        for _ in 0..<1000 where !done() {
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
    }

    private func state(in url: URL) -> String? {
        URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "state" }?.value
    }

    @MainActor
    func testSystemSignInOpensSheetWithAuthorizeURLAndReturnScheme() async {
        StubURLProtocol.install { req in self.reply(req.url!, status: 200) }
        let model = makeModel(MemorySessionStore(nil))
        var openedURL: URL?
        var openedScheme: String?
        let sheet = FakeSystemSheet(startResult: true)
        model.makeSystemSheet = { url, scheme, _ in
            openedURL = url
            openedScheme = scheme
            return sheet
        }

        model.signIn(create: false)
        await waitUntil { openedURL != nil }

        XCTAssertEqual(openedScheme, "scalvs", "the sheet returns to the product's callback scheme")
        XCTAssertEqual(openedURL?.host, "id.cumuluscloud.app")
        let items = URLComponents(url: openedURL!, resolvingAgainstBaseURL: false)?.queryItems ?? []
        XCTAssertTrue(items.contains(URLQueryItem(name: "client_id", value: "scalvs-client")))
        XCTAssertTrue(sheet.started)
        XCTAssertTrue(model.busy, "the sign-in stays busy until the sheet reports back")
        XCTAssertNil(model.note)
        XCTAssertNil(model.embeddedAuth, "the system path never shows the embedded sheet")
    }

    @MainActor
    func testFailedSheetStartSaysSoAndDropsTheRequest() async {
        StubURLProtocol.install { req in self.reply(req.url!, status: 200) }
        let model = makeModel(MemorySessionStore(nil))
        var openedURL: URL?
        model.makeSystemSheet = { url, _, _ in
            openedURL = url
            return FakeSystemSheet(startResult: false)
        }

        model.signIn(create: false)
        await waitUntil { model.note != nil }

        XCTAssertEqual(model.note, "Sign-in could not start. Please try again.")
        XCTAssertFalse(model.busy)
        // The request was dropped with the failure, so a callback carrying its state is not exchanged.
        let state = self.state(in: openedURL!)
        XCTAssertNotNil(state)
        var c = URLComponents(string: "scalvs://auth")!
        c.queryItems = [URLQueryItem(name: "state", value: state), URLQueryItem(name: "code", value: "code-x")]
        model.handleCallback(c.url!)
        XCTAssertNil(model.session)
        XCTAssertEqual(StubURLProtocol.requests().map { $0.httpMethod }, ["HEAD"], "only the issuer probe was sent")
    }

    @MainActor
    func testCancelSignInCancelsTheOpenSheet() async {
        StubURLProtocol.install { req in self.reply(req.url!, status: 200) }
        let model = makeModel(MemorySessionStore(nil))
        let sheet = FakeSystemSheet(startResult: true)
        var opened = false
        model.makeSystemSheet = { _, _, _ in
            opened = true
            return sheet
        }

        model.signIn(create: false)
        await waitUntil { opened }
        model.cancelSignIn()

        XCTAssertTrue(sheet.cancelled)
        XCTAssertFalse(model.busy)
        XCTAssertNil(model.session)
    }

    @MainActor
    func testSheetCallbackIsHandedToFinishSystemAndSignsIn() async {
        StubURLProtocol.install { req in
            if req.httpMethod == "HEAD" { return self.reply(req.url!, status: 200) }
            return self.reply(req.url!, status: 200, body: #"{"access_token":"tok-sheet","expires_in":3600}"#)
        }
        let store = MemorySessionStore(nil)
        let model = makeModel(store)
        var openedURL: URL?
        var finished: ((URL?, Error?) -> Void)?
        model.makeSystemSheet = { url, _, done in
            openedURL = url
            finished = done
            return FakeSystemSheet(startResult: true)
        }

        model.signIn(create: false)
        await waitUntil { finished != nil }

        var c = URLComponents(string: "scalvs://auth")!
        c.queryItems = [URLQueryItem(name: "state", value: state(in: openedURL!)),
                        URLQueryItem(name: "code", value: "code-sheet")]
        finished?(c.url!, nil)
        await waitUntil { model.session != nil }

        XCTAssertEqual(model.session?.token, "tok-sheet")
        XCTAssertEqual(store.current?.token, "tok-sheet")
        XCTAssertFalse(model.busy)
        XCTAssertNil(model.note)
    }
}
