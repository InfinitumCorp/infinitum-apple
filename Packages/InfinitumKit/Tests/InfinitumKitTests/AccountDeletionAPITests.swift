import Foundation
@testable import InfinitumKit
import XCTest

/// `ProductConfig.accountDeletionAPI` feeds the in-app Delete account control (store rules,
/// section 2). It is optional and https-only, so a missing or unsafe value keeps the control hidden.
final class AccountDeletionAPITests: XCTestCase {
    private let endpoint = URL(string: "https://id.cumuluscloud.app/api/id/account/delete")!

    override func tearDown() {
        StubURLProtocol.reset()
        super.tearDown()
    }

    private func decode(_ extra: String) throws -> ProductConfig {
        let json = #"{"id":"x","name":"X","tagline":"t","clientId":"x","home":"https://x.example"\#(extra)}"#
        return try ProductConfig.decode(Data(json.utf8))
    }

    private var session: CumulusSession {
        CumulusSession(token: "tok-123", profileJSON: "{}", until: Date().addingTimeInterval(3600))
    }

    private func reply(_ url: URL, status: Int, body: String = "") -> (HTTPURLResponse, Data) {
        (HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)!, Data(body.utf8))
    }

    // MARK: Config

    func testAPIIsNilWhenTheKeyIsMissing() throws {
        XCTAssertNil(try decode("").accountDeletionAPI)
    }

    func testAPIKeepsAnHttpsAddress() throws {
        let p = try decode(#","accountDeletionAPI":"https://id.cumuluscloud.app/api/id/account/delete""#)
        XCTAssertEqual(p.accountDeletionAPI, endpoint)
    }

    func testAPIDropsPlainHttpAndOtherSchemes() throws {
        XCTAssertNil(try decode(#","accountDeletionAPI":"http://id.cumuluscloud.app/api/id/account/delete""#).accountDeletionAPI)
        XCTAssertNil(try decode(#","accountDeletionAPI":"file:///etc/passwd""#).accountDeletionAPI)
        XCTAssertNil(try decode(#","accountDeletionAPI":"https:""#).accountDeletionAPI)
    }

    func testAPIIsIndependentOfTheDeletionPage() throws {
        let p = try decode(#","accountDeletionURL":"https://x.example/account/delete""#)
        XCTAssertNil(p.accountDeletionAPI, "the public page must not enable the in-app control")
    }

    func testInitKeepsHttpsAPIAndDropsHttp() {
        let home = URL(string: "https://x.example")!
        let kept = ProductConfig(id: "x", name: "X", tagline: "t", clientId: "x", home: home, accountDeletionAPI: endpoint)
        let dropped = ProductConfig(id: "x", name: "X", tagline: "t", clientId: "x", home: home,
                                    accountDeletionAPI: URL(string: "http://id.cumuluscloud.app/api/id/account/delete"))
        XCTAssertEqual(kept.accountDeletionAPI, endpoint)
        XCTAssertNil(dropped.accountDeletionAPI)
        XCTAssertNil(ProductConfig(id: "x", name: "X", tagline: "t", clientId: "x", home: home).accountDeletionAPI)
    }

    /// No bundled product has a deletion endpoint yet, so the in-app control appears in none of them.
    func testBundledProductsHaveNoDeletionAPIYet() throws {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let apps = root.appendingPathComponent("Apps")
        let dirs = try FileManager.default.contentsOfDirectory(at: apps, includingPropertiesForKeys: nil)
        var checked = 0
        for dir in dirs {
            let file = dir.appendingPathComponent("Product.json")
            guard FileManager.default.fileExists(atPath: file.path) else { continue }
            let p = try ProductConfig.decode(Data(contentsOf: file))
            XCTAssertNil(p.accountDeletionAPI, "\(dir.lastPathComponent) has a deletion API; confirm it is the real Cumulus ID route")
            checked += 1
        }
        XCTAssertGreaterThan(checked, 0)
    }

    // MARK: Request

    func testDeleteRequestPostsBearerTokenToEndpoint() {
        let req = CumulusID.deleteAccountRequest(session, endpoint: endpoint)
        XCTAssertEqual(req.url, endpoint)
        XCTAssertEqual(req.httpMethod, "POST")
        XCTAssertEqual(req.value(forHTTPHeaderField: "authorization"), "Bearer tok-123")
        XCTAssertEqual(req.timeoutInterval, 20)
    }

    // MARK: Network

    func testDeleteAccountSucceedsOn2xx() async throws {
        StubURLProtocol.install { req in self.reply(req.url!, status: 204) }
        let cid = CumulusID(product: ProductConfig(id: "x", name: "X", tagline: "t", clientId: "x",
                                                   home: URL(string: "https://x.example")!))
        try await cid.deleteAccount(session, endpoint: endpoint, session: StubURLProtocol.session())
        XCTAssertEqual(StubURLProtocol.requests().map { $0.url }, [endpoint])
    }

    func testDeleteAccountThrowsWithCumulusIDsErrorText() async {
        StubURLProtocol.install { req in self.reply(req.url!, status: 403, body: #"{"error":"Not allowed"}"#) }
        let cid = CumulusID(product: ProductConfig(id: "x", name: "X", tagline: "t", clientId: "x",
                                                   home: URL(string: "https://x.example")!))
        do {
            try await cid.deleteAccount(session, endpoint: endpoint, session: StubURLProtocol.session())
            XCTFail("a 403 must throw")
        } catch {
            XCTAssertEqual(error as? CumulusIDError, .server("Not allowed"))
        }
    }

    // MARK: AppModel

    @MainActor
    private func makeModel(_ store: MemorySessionStore, api: URL?) -> AppModel {
        let product = ProductConfig(id: "x", name: "X", tagline: "t", clientId: "x",
                                    home: URL(string: "https://x.example")!, accountDeletionAPI: api)
        return AppModel(product: product, bundle: Bundle(for: AccountDeletionAPITests.self),
                        store: store, urlSession: StubURLProtocol.session())
    }

    @MainActor
    func testDeleteAccountClearsTheSessionOnSuccess() async {
        StubURLProtocol.install { req in self.reply(req.url!, status: 204) }
        let store = MemorySessionStore(session)
        let model = makeModel(store, api: endpoint)
        XCTAssertNotNil(model.session)

        await model.deleteAccount()

        XCTAssertNil(model.session)
        XCTAssertNil(store.load())
        XCTAssertEqual(model.note, "Your account was deleted.")
        XCTAssertTrue(StubURLProtocol.requests().contains { $0.url == endpoint }, "the delete call was sent")
    }

    @MainActor
    func testDeleteAccountKeepsTheSessionWhenCumulusIDRefuses() async {
        StubURLProtocol.install { req in self.reply(req.url!, status: 500, body: #"{"error":"Try later"}"#) }
        let store = MemorySessionStore(session)
        let model = makeModel(store, api: endpoint)

        await model.deleteAccount()

        XCTAssertNotNil(model.session, "a failed delete must not sign the person out")
        XCTAssertNotNil(store.load())
        XCTAssertEqual(model.note, "Your account could not be deleted: Try later")
    }

    @MainActor
    func testDeleteAccountDoesNothingWithoutAnEndpoint() async {
        StubURLProtocol.install { req in self.reply(req.url!, status: 204) }
        let model = makeModel(MemorySessionStore(session), api: nil)

        await model.deleteAccount()

        XCTAssertNotNil(model.session)
        XCTAssertTrue(StubURLProtocol.requests().isEmpty, "no request is sent without an endpoint")
    }
}
