import Foundation
@testable import InfinitumKit
import XCTest

/// Round trips through the real Keychain. Each test uses its own service name and clears it afterwards,
/// so no test touches a real Cumulus ID session.
final class SessionStoreTests: XCTestCase {
    private var service = ""
    private var store: SessionStore!

    override func setUp() {
        super.setUp()
        service = "com.infinitum.tests.session.\(UUID().uuidString)"
        store = SessionStore(service: service)
    }

    override func tearDown() {
        store.clear()
        store = nil
        super.tearDown()
    }

    private func session(_ token: String) -> CumulusSession {
        CumulusSession(token: token, profileJSON: #"{"email":"a@b.c"}"#, until: Date(timeIntervalSince1970: 4_102_444_800))
    }

    func testLoadWithNothingStoredReturnsNil() {
        XCTAssertNil(store.load())
    }

    func testSaveThenLoadReturnsTheSameSession() {
        let saved = session("tok-save")
        store.save(saved)
        XCTAssertEqual(store.load(), saved)
    }

    func testSaveAgainReplacesTheStoredSession() {
        store.save(session("first"))
        store.save(session("second"))
        XCTAssertEqual(store.load()?.token, "second")
    }

    func testClearRemovesTheStoredSession() {
        store.save(session("to-clear"))
        store.clear()
        XCTAssertNil(store.load())
    }

    func testServicesAreIsolated() {
        let other = SessionStore(service: service + ".other")
        defer { other.clear() }
        store.save(session("mine"))
        XCTAssertNil(other.load(), "a different service must not see this session")
    }
}
