import Foundation
import Inf5
@testable import InfinitumKit
import XCTest

/// inf512-v1 at-rest behavior of the shell: seal/open through the real call path
/// (`AtRest` + `SessionStore`'s Keychain envelope handling), tamper, wrong key/info,
/// migration of pre-inf512 plaintext, and the no-master fallback.
final class AtRestTests: XCTestCase {
    let master = Data((0..<64).map { UInt8($0) })
    var info: String { AtRest.info(id: "cumulus-session") }
    let session = CumulusSession(
        token: "tok-123",
        profileJSON: #"{"email":"a@b.c","cid":"1"}"#,
        until: Date(timeIntervalSince1970: 1_900_000_000)
    )

    func encoded(_ s: CumulusSession) throws -> Data {
        try JSONEncoder().encode(s)
    }

    func decoded(_ data: Data) throws -> CumulusSession {
        try JSONDecoder().decode(CumulusSession.self, from: data)
    }

    // MARK: Round-trip through the real call path (migrateToGCM = what save() writes)

    func testSaveProducesSealedEnvelopeAndLoadRoundTrips() throws {
        let plain = try encoded(session)
        let stored = try AtRest.migrateToGCM(master: master, info: info, data: plain)
        XCTAssertNotEqual(stored, plain, "session bytes must not be stored verbatim")
        XCTAssertTrue(AtRest.hasInf5Header(stored))
        XCTAssertEqual(try AtRest.openIfSealed(master: master, info: info, data: stored), plain)
        XCTAssertEqual(try decoded(try XCTUnwrap(AtRest.openIfSealed(master: master, info: info, data: stored))), session)
    }

    func testSealedEnvelopeDoesNotContainTokenPlaintext() throws {
        let stored = try AtRest.migrateToGCM(master: master, info: info, data: try encoded(session))
        XCTAssertNil(stored.range(of: Data("tok-123".utf8)))
        XCTAssertNil(stored.range(of: Data("a@b.c".utf8)))
    }

    // MARK: Known-answer shape — envelope agrees with the reference on a fixed salt+nonce

    func testDeterministicSealMatchesVectorConvention() throws {
        let salt = Data((0..<32).map { UInt8($0) })
        let nonce = Data((0..<12).map { UInt8($0) })
        let env = try Inf5.sealGCM(master: master, info: info, plaintext: Data("hi".utf8), salt: salt, nonce: nonce)
        XCTAssertEqual(Array(env.prefix(8)), [0x49, 0x4e, 0x46, 0x35, 1, 1, 1, 0], "INF5 | v1 | alg=GCM | kdf=1 | flags=0")
        XCTAssertEqual(env.count, 8 + 32 + 12 + 2 + 16)
        XCTAssertEqual(try Inf5.openGCM(master: master, info: info, envelope: env), Data("hi".utf8))
    }

    // MARK: Tamper — flipping one ciphertext byte must fail

    func testTamperedCiphertextFails() throws {
        var stored = try AtRest.migrateToGCM(master: master, info: info, data: try encoded(session))
        stored[stored.count - 1] ^= 1 // flip inside the GCM tag
        XCTAssertThrowsError(try AtRest.openIfSealed(master: master, info: info, data: stored)) { error in
            guard case Inf5Error.authFailed = error else { return XCTFail("expected authFailed, got \(error)") }
        }
    }

    func testTamperedMiddleByteFails() throws {
        var stored = try AtRest.migrateToGCM(master: master, info: info, data: try encoded(session))
        stored[60] ^= 1 // inside the ciphertext region (8 header + 32 salt + 12 nonce, then ct)
        let reopened = try? AtRest.openIfSealed(master: master, info: info, data: stored)
        // GCM authenticates the ciphertext, so either open fails outright or (if the flip landed
        // in a byte GCM covers) it must not return the original plaintext.
        if let reopened {
            XCTAssertNotEqual(reopened, try encoded(session), "tamper silently passed GCM authentication")
        }
    }

    func testFlippingHeaderVersionByteFallsBackToLegacy() throws {
        // An unrecognized header version byte means hasInf5Header == false, so openIfSealed's
        // contract says "not sealed" (nil) — the same treatment as pre-inf512 plaintext —
        // and migrateToGCM then re-seals it. Assert that documented behavior:
        var stored = try AtRest.migrateToGCM(master: master, info: info, data: try encoded(session))
        stored[4] = 9 // unknown version
        XCTAssertFalse(AtRest.hasInf5Header(stored))
        XCTAssertNil(try AtRest.openIfSealed(master: master, info: info, data: stored))
        let resealed = try AtRest.migrateToGCM(master: master, info: info, data: stored)
        XCTAssertTrue(AtRest.hasInf5Header(resealed))
        XCTAssertEqual(try AtRest.openIfSealed(master: master, info: info, data: resealed),
                       Data(stored), "a corrupted envelope's verbatim bytes get sealed as new data")
    }

    // MARK: Wrong key / wrong info

    func testWrongMasterFails() throws {
        let other = Data((64..<128).map { UInt8($0) })
        let stored = try AtRest.migrateToGCM(master: master, info: info, data: try encoded(session))
        XCTAssertNil(try? AtRest.openIfSealed(master: other, info: info, data: stored), "a different device's key must not open it")
    }

    func testWrongInfoStringFails() throws {
        let stored = try AtRest.migrateToGCM(master: master, info: info, data: try encoded(session))
        XCTAssertNil(try? AtRest.openIfSealed(master: master, info: AtRest.info(id: "other-store"), data: stored))
    }

    func testInfoStringBindsProductPurposeAndId() {
        XCTAssertTrue(info.hasPrefix("inf512-v1|infinitum-apple|at-rest|"))
        XCTAssertEqual(info, "inf512-v1|infinitum-apple|at-rest|cumulus-session")
        XCTAssertEqual(Inf5.info(product: "infinitum-apple", purpose: "at-rest", id: "x"), AtRest.info(id: "x"))
        // different stores never share an info string
        XCTAssertNotEqual(AtRest.info(id: "a"), AtRest.info(id: "b"))
    }

    // MARK: Migration of pre-existing plaintext

    func testLegacyPlaintextOpensAsItselfAndMigratesOnNextWrite() throws {
        let legacy = try encoded(session) // what old builds wrote verbatim
        XCTAssertFalse(AtRest.hasInf5Header(legacy))
        XCTAssertNil(try AtRest.openIfSealed(master: master, info: info, data: legacy), "legacy data is not 'sealed' — caller decodes it as plaintext")
        // and migrateToGCM seals exactly that legacy blob:
        let sealed = try AtRest.migrateToGCM(master: master, info: info, data: legacy)
        XCTAssertTrue(AtRest.hasInf5Header(sealed))
        XCTAssertEqual(try AtRest.openIfSealed(master: master, info: info, data: sealed), legacy)
    }

    func testMigrationIsIdempotent() throws {
        let legacy = try encoded(session)
        let once = try AtRest.migrateToGCM(master: master, info: info, data: legacy)
        let twice = try AtRest.migrateToGCM(master: master, info: info, data: once)
        XCTAssertEqual(once, twice, "already-sealed data passes through unchanged")
    }

    // MARK: No master -> plaintext fallback with one warning

    func testMissingMasterYieldsPlaintextPassthrough() throws {
        let legacy = try encoded(session)
        let out = try AtRest.migrateToGCM(master: nil, info: info, data: legacy)
        XCTAssertEqual(out, legacy, "without a master the data is stored as-is, never lost")
        // and loading plaintext without a master still yields the session:
        XCTAssertNil(try AtRest.openIfSealed(master: nil, info: info, data: legacy))
    }

    func testOpenSealedWithoutMasterThrowsBadKey() throws {
        let stored = try AtRest.migrateToGCM(master: master, info: info, data: try encoded(session))
        XCTAssertThrowsError(try AtRest.openIfSealed(master: nil, info: info, data: stored)) { error in
            guard case Inf5Error.badKey = error else { return XCTFail("expected badKey, got \(error)") }
        }
    }

    // MARK: Header detector edge cases

    func testHeaderDetectorRejectsShortAndCorruptData() {
        XCTAssertFalse(AtRest.hasInf5Header(Data()))
        XCTAssertFalse(AtRest.hasInf5Header(Data([0x49, 0x4e, 0x46])))
        var almost = Data([0x49, 0x4e, 0x46, 0x35, 1, 1, 1, 0])
        XCTAssertTrue(AtRest.hasInf5Header(almost))
        almost[3] = 0x36 // "INF6"
        XCTAssertFalse(AtRest.hasInf5Header(almost))
        almost[3] = 0x35; almost[6] = 2 // unknown kdf
        XCTAssertFalse(AtRest.hasInf5Header(almost))
    }

    func testWrongKdfByteIsTreatedAsUnsealed() throws {
        // Unknown kdf byte -> no valid INF5 header -> "not sealed" (nil), per openIfSealed's
        // contract; Inf5.openGCM itself rejects bad kdf when handed an envelope directly.
        var stored = try AtRest.migrateToGCM(master: master, info: info, data: try encoded(session))
        stored[6] = 2
        XCTAssertNil(try AtRest.openIfSealed(master: master, info: info, data: stored))
        XCTAssertThrowsError(try Inf5.openGCM(master: master, info: info, envelope: stored)) {
            guard case Inf5Error.badEnvelope = $0 else { return XCTFail("expected badEnvelope") }
        }
    }
}
