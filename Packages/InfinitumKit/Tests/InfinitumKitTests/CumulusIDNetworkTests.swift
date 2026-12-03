import Foundation
@testable import InfinitumKit
import XCTest

/// Answers every request made through a session that uses it, so the network code in
/// `CumulusID` can be tested without touching the network. Handlers are set per test.
final class StubURLProtocol: URLProtocol {
    typealias Handler = (URLRequest) throws -> (HTTPURLResponse, Data)

    private static let lock = NSLock()
    private static var handler: Handler?
    private(set) static var seen: [URLRequest] = []

    static func install(_ handler: @escaping Handler) {
        lock.lock(); defer { lock.unlock() }
        self.handler = handler
        seen = []
    }

    static func reset() {
        lock.lock(); defer { lock.unlock() }
        handler = nil
        seen = []
    }

    static func requests() -> [URLRequest] {
        lock.lock(); defer { lock.unlock() }
        return seen
    }

    /// URLSession passes a request body to a URLProtocol as a stream, so read it from there.
    static func body(of request: URLRequest) -> Data {
        if let data = request.httpBody { return data }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open()
        defer { stream.close() }
        var data = Data()
        let chunk = 1024
        var buffer = [UInt8](repeating: 0, count: chunk)
        while stream.hasBytesAvailable {
            let read = stream.read(&buffer, maxLength: chunk)
            if read <= 0 { break }
            data.append(buffer, count: read)
        }
        return data
    }

    static func session() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StubURLProtocol.self]
        return URLSession(configuration: config)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lock.lock()
        Self.seen.append(request)
        let current = Self.handler
        Self.lock.unlock()
        guard let current else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
            return
        }
        do {
            let (response, data) = try current(request)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

final class CumulusIDNetworkTests: XCTestCase {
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

    private func response(_ url: URL, status: Int) -> HTTPURLResponse {
        HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)!
    }

    private func authRequest() -> AuthRequest {
        let cid = CumulusID(product: product)
        return cid.authorizeRequest(issuer: product.issuers[0], home: product.home, create: false,
                                    pkce: PKCE(verifier: "verifier-for-tests"), state: "state-1")
    }

    func testExchangeSendsCodeAndReturnsSessionFromTokenResponse() async throws {
        let cid = CumulusID(product: product)
        let now = Date(timeIntervalSince1970: 1_000)
        StubURLProtocol.install { request in
            let body = try JSONSerialization.jsonObject(with: StubURLProtocol.body(of: request)) as? [String: Any]
            XCTAssertEqual(body?["code"] as? String, "code-123")
            XCTAssertEqual(body?["code_verifier"] as? String, "verifier-for-tests")
            let json = #"{"access_token":"tok-abc","expires_in":600,"profile":{"email":"a@example.com"}}"#
            return (self.response(request.url!, status: 200), Data(json.utf8))
        }

        let session = try await cid.exchange(code: "code-123", request: authRequest(),
                                             session: StubURLProtocol.session(), now: now)

        XCTAssertEqual(session.token, "tok-abc")
        XCTAssertEqual(session.until, now.addingTimeInterval(600))
        XCTAssertEqual(session.displayName, "a@example.com")
        let sent = StubURLProtocol.requests()
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(sent.first?.url?.absoluteString, "https://id.cumuluscloud.app/api/id/token")
        XCTAssertEqual(sent.first?.httpMethod, "POST")
    }

    func testExchangeRefusedByServerThrowsServerErrorWithCumulusText() async {
        let cid = CumulusID(product: product)
        StubURLProtocol.install { request in
            (self.response(request.url!, status: 400), Data(#"{"error":"code expired"}"#.utf8))
        }

        do {
            _ = try await cid.exchange(code: "old", request: authRequest(), session: StubURLProtocol.session())
            XCTFail("An error response must not produce a session")
        } catch let error as CumulusIDError {
            XCTAssertEqual(error, .server("code expired"))
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
    }

    func testExchangeWithoutTokenInSuccessfulResponseIsRefused() async {
        let cid = CumulusID(product: product)
        StubURLProtocol.install { request in
            (self.response(request.url!, status: 200), Data(#"{"expires_in":600}"#.utf8))
        }

        do {
            _ = try await cid.exchange(code: "c", request: authRequest(), session: StubURLProtocol.session())
            XCTFail("A response without an access token must not produce a session")
        } catch let error as CumulusIDError {
            XCTAssertEqual(error, .server("Cumulus ID answered 200."))
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
    }

    func testSignOutPostsBearerTokenToIssuer() async {
        let cid = CumulusID(product: product)
        let session = CumulusSession(token: "tok-xyz", profileJSON: "{}", until: Date().addingTimeInterval(3600))
        StubURLProtocol.install { request in
            (self.response(request.url!, status: 200), Data())
        }

        await cid.signOut(session, issuer: product.issuers[0], session: StubURLProtocol.session())

        let sent = StubURLProtocol.requests()
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(sent.first?.url?.absoluteString, "https://id.cumuluscloud.app/api/id/signout")
        XCTAssertEqual(sent.first?.httpMethod, "POST")
        XCTAssertEqual(sent.first?.value(forHTTPHeaderField: "authorization"), "Bearer tok-xyz")
    }

    func testSignOutCompletesQuietlyWhenNetworkFails() async {
        let cid = CumulusID(product: product)
        let session = CumulusSession(token: "tok", profileJSON: "{}", until: Date().addingTimeInterval(3600))
        StubURLProtocol.install { _ in throw URLError(.notConnectedToInternet) }

        // The local sign-out does not depend on this call, so a failure is swallowed.
        await cid.signOut(session, issuer: product.issuers[0], session: StubURLProtocol.session())

        XCTAssertEqual(StubURLProtocol.requests().count, 1)
    }

    func testAnswersIsTrueForServerErrorFreeStatuses() async {
        let url = URL(string: "https://id.cumuluscloud.app/")!
        StubURLProtocol.install { request in (self.response(request.url!, status: 404), Data()) }
        let found = await CumulusID.answers(url, session: StubURLProtocol.session())
        XCTAssertTrue(found, "A 404 still means the host answered")

        StubURLProtocol.install { request in (self.response(request.url!, status: 503), Data()) }
        let down = await CumulusID.answers(url, session: StubURLProtocol.session())
        XCTAssertFalse(down, "A 5xx means the mirror is not usable")
    }

    func testAnswersIsFalseWhenNoResponse() async {
        StubURLProtocol.install { _ in throw URLError(.timedOut) }
        let answered = await CumulusID.answers(URL(string: "https://id.cumuluscloud.app/")!,
                                               session: StubURLProtocol.session())
        XCTAssertFalse(answered)
    }

    func testAnswersSendsHeadRequest() async {
        StubURLProtocol.install { request in (self.response(request.url!, status: 200), Data()) }
        _ = await CumulusID.answers(URL(string: "https://ru.id.cumuluscloud.app/")!,
                                    session: StubURLProtocol.session())
        XCTAssertEqual(StubURLProtocol.requests().first?.httpMethod, "HEAD")
    }
}

/// `AppModel` sign-out uses the injected `URLSession`, so the Cumulus ID call is tested without the network.
final class AppModelSignOutNetworkTests: XCTestCase {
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

    @MainActor
    func testSignOutWithLiveSessionEndsItAtCumulusIDThroughInjectedSession() async throws {
        let saved = CumulusSession(token: "tok-live", profileJSON: "{}", until: Date().addingTimeInterval(3600))
        let store = MemorySessionStore(saved)
        StubURLProtocol.install { request in
            (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!, Data())
        }
        let model = AppModel(product: product, bundle: Bundle(for: AppModelSignOutNetworkTests.self),
                             store: store, urlSession: StubURLProtocol.session())

        let remote = model.signOut()
        await remote.value

        XCTAssertNil(model.session)
        XCTAssertNil(store.current)
        let sent = StubURLProtocol.requests()
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(sent.first?.url?.absoluteString, "https://id.cumuluscloud.app/api/id/signout")
        XCTAssertEqual(sent.first?.value(forHTTPHeaderField: "authorization"), "Bearer tok-live")
    }

    @MainActor
    func testSignOutWithoutSessionSendsNoRequest() async {
        let store = MemorySessionStore(nil)
        StubURLProtocol.install { request in
            (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!, Data())
        }
        let model = AppModel(product: product, bundle: Bundle(for: AppModelSignOutNetworkTests.self),
                             store: store, urlSession: StubURLProtocol.session())

        await model.signOut().value

        XCTAssertTrue(StubURLProtocol.requests().isEmpty, "nothing to end at Cumulus ID without a session")
    }

    @MainActor
    func testSignOutStillClearsThisDeviceWhenCumulusIDIsUnreachable() async {
        let saved = CumulusSession(token: "tok-live", profileJSON: "{}", until: Date().addingTimeInterval(3600))
        let store = MemorySessionStore(saved)
        StubURLProtocol.install { _ in throw URLError(.notConnectedToInternet) }
        let model = AppModel(product: product, bundle: Bundle(for: AppModelSignOutNetworkTests.self),
                             store: store, urlSession: StubURLProtocol.session())

        await model.signOut(note: "Signed out.").value

        XCTAssertNil(model.session, "the session ends on this device even though the remote call failed")
        XCTAssertNil(store.current)
        XCTAssertEqual(model.note, "Signed out.")
        XCTAssertEqual(StubURLProtocol.requests().count, 1, "the call was attempted once and not retried")
    }
}
