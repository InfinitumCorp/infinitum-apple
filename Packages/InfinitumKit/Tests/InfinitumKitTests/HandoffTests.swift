import Foundation
@testable import InfinitumKit
import XCTest

/// Edge cases for the session handoff script and start URL. Uses the same product shape as the main test file.
final class HandoffTests: XCTestCase {
    let scalvs = ProductConfig(
        id: "scalvs", name: "SCALVS.ai", tagline: "t", clientId: "scalvs",
        home: URL(string: "https://scalvs.app")!, mirrors: [URL(string: "https://ru.scalvs.app")!],
        issuers: [URL(string: "https://id.cumuluscloud.app")!],
        analytics: true
    )

    /// `json` output is pasted into a script, so it must never contain a raw `<`, U+2028 or U+2029,
    /// and it must still decode back to the original text.
    func testJSONEscapesAngleBracketAndLineSeparators() throws {
        let text = "a</script>\u{2028}b\u{2029}c"
        let out = Handoff.json(text)
        XCTAssertFalse(out.contains("<"))
        XCTAssertFalse(out.contains("\u{2028}"))
        XCTAssertFalse(out.contains("\u{2029}"))
        let decoded = try JSONSerialization.jsonObject(with: Data(out.utf8), options: [.fragmentsAllowed]) as? String
        XCTAssertEqual(decoded, text)
    }

    /// A session value with line separators or `</script>` cannot break out of the injected script.
    func testSessionScriptStaysOneScriptWhenTokenHasHostileCharacters() {
        let s = CumulusSession(token: "x\u{2028}</script>\u{2029}", profileJSON: "{}", until: Date(timeIntervalSince1970: 2))
        let script = Handoff.sessionScript(product: scalvs, session: s)
        XCTAssertFalse(script.contains("\u{2028}"))
        XCTAssertFalse(script.contains("\u{2029}"))
        XCTAssertFalse(script.contains("</script>"))
    }

    /// The handoff keeps the home page's path and query, and only adds the fragment.
    func testStartURLKeepsHomePathAndQueryAndAddsFragment() throws {
        var p = scalvs
        p.handoffFragment = true
        let s = CumulusSession(token: "t", profileJSON: "{}", until: Date(timeIntervalSince1970: 1))
        let home = URL(string: "https://scalvs.app/app?lang=en")!
        let url = Handoff.startURL(product: p, home: home, session: s)
        XCTAssertEqual(url.path, "/app")
        XCTAssertEqual(URLComponents(url: url, resolvingAgainstBaseURL: false)?.query, "lang=en")
        XCTAssertTrue(url.fragment?.hasPrefix("cid_handoff=") == true)
    }
}
