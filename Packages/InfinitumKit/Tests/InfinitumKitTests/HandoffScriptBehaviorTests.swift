import Foundation
import JavaScriptCore
@testable import InfinitumKit
import XCTest

/// Runs the injected handoff script in a real JavaScript engine, so the host gate is tested by behaviour,
/// not by the script's text. The session token must reach only the product's own hosts.
final class HandoffScriptBehaviorTests: XCTestCase {
    let product = ProductConfig(
        id: "scalvs", name: "SCALVS.ai", tagline: "t", clientId: "scalvs",
        home: URL(string: "https://scalvs.app")!, mirrors: [URL(string: "https://ru.scalvs.app")!],
        issuers: [URL(string: "https://id.cumuluscloud.app")!],
        analytics: true
    )

    /// Runs the script as if the page were at `host`, and returns every `sessionStorage.setItem` call as [key, value].
    private func storedItems(onHost host: String) throws -> [[String]] {
        let session = CumulusSession(token: "tok", profileJSON: #"{"email":"a@b.c"}"#, until: Date(timeIntervalSince1970: 2))
        let script = Handoff.sessionScript(product: product, session: session)
        let context = try XCTUnwrap(JSContext())
        var exception: JSValue?
        context.exceptionHandler = { _, value in exception = value }
        context.evaluateScript("""
        var calls = [];
        var location = { host: \(Handoff.json(host)) };
        var sessionStorage = { setItem: function (k, v) { calls.push([k, v]); } };
        """)
        context.evaluateScript(script)
        XCTAssertNil(exception, "handoff script threw: \(String(describing: exception))")
        let text = try XCTUnwrap(context.evaluateScript("JSON.stringify(calls)").toString())
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [[String]])
    }

    func testStoresSessionOnTheProductHost() throws {
        let items = try storedItems(onHost: "scalvs.app")
        XCTAssertEqual(items.count, 1)
        XCTAssertEqual(items.first?.first, "cumulus-id:scalvs")
        let stored = Data(try XCTUnwrap(items.first?.last).utf8)
        let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: stored) as? [String: Any])
        XCTAssertEqual(obj["token"] as? String, "tok")
    }

    func testStoresSessionOnAMirrorHostWhateverTheHostCase() throws {
        XCTAssertEqual(try storedItems(onHost: "RU.Scalvs.APP").count, 1)
    }

    func testDoesNotStoreSessionOnOtherHosts() throws {
        XCTAssertEqual(try storedItems(onHost: "example.com").count, 0)
        XCTAssertEqual(try storedItems(onHost: "scalvs.app.example.com").count, 0)
        XCTAssertEqual(try storedItems(onHost: "id.cumuluscloud.app").count, 0)
    }
}
