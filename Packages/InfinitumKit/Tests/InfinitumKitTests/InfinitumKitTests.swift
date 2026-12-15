import Foundation
@testable import InfinitumKit
import JavaScriptCore
import XCTest

final class InfinitumKitTests: XCTestCase {
    let scalvs = ProductConfig(
        id: "scalvs", name: "SCALVS.ai", tagline: "t", clientId: "scalvs",
        home: URL(string: "https://scalvs.app")!, mirrors: [URL(string: "https://ru.scalvs.app")!],
        issuers: [URL(string: "https://id.cumuluscloud.app")!, URL(string: "https://ru.id.cumuluscloud.app")!],
        analytics: true
    )

    func testMonochromeTokensAndRadii() {
        // Accent is ink. These are the light-mode source hexes behind Theme.accent.
        let light: [UInt32] = [
            Palette.paper, Palette.ink, Palette.ink2, Palette.muted, Palette.line,
            Palette.hairline, Palette.subtle, Palette.accentSoft, Palette.fail,
        ]
        let forbidden: [UInt32] = [0x2454DD, 0x5B3FD1, 0x1F9D55, 0x0F8A6A, 0xD1342F, 0xB42318, 0xB3261E]
        XCTAssertEqual(Palette.ink, 0x111820)
        XCTAssertEqual(Palette.paper, 0xFFFFFF)
        XCTAssertEqual(Palette.ink2, 0x232C36)
        XCTAssertEqual(Palette.muted, 0x52606B)
        XCTAssertEqual(Palette.line, 0xD6DCE1)
        XCTAssertEqual(Palette.hairline, 0xEBEFF2)
        XCTAssertEqual(Palette.subtle, 0xF4F6F8)
        XCTAssertEqual(Palette.accentSoft, 0xE9ECEF)
        XCTAssertEqual(Palette.inkDark, 0xE7EDF2)
        XCTAssertEqual(Palette.paperDark, 0x0E1114)
        XCTAssertTrue(light.allSatisfy { !forbidden.contains($0) })
        XCTAssertEqual(Theme.Radius.xs, 6)
        XCTAssertEqual(Theme.Radius.sm, 8)
        XCTAssertEqual(Theme.Radius.md, 12)
        XCTAssertEqual(Theme.Radius.lg, 16)
        XCTAssertEqual(Theme.Radius.xl, 24)
        XCTAssertEqual(Theme.Radius.pill, 999)
    }

    func testPKCEMatchesRFC7636AppendixB() {
        let pkce = PKCE(verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        XCTAssertEqual(pkce.challenge, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    }

    func testRandomVerifierIsLongEnough() {
        let v = PKCE().verifier
        XCTAssertGreaterThanOrEqual(v.count, 43)
        XCTAssertNil(v.rangeOfCharacter(from: CharacterSet(charactersIn: "+/=")))
    }

    func testAuthorizeURLEmbeddedUsesOriginRoot() throws {
        let cid = CumulusID(product: scalvs)
        let req = cid.authorizeRequest(issuer: scalvs.issuers[0], home: URL(string: "https://scalvs.app/some/page?x=1")!, create: true, pkce: PKCE(verifier: "v".padding(toLength: 43, withPad: "v", startingAt: 0)), state: "st")
        let c = try XCTUnwrap(URLComponents(url: req.url, resolvingAgainstBaseURL: false))
        XCTAssertEqual(c.host, "id.cumuluscloud.app")
        XCTAssertEqual(c.path, "/api/id/authorize")
        let q = Dictionary(uniqueKeysWithValues: (c.queryItems ?? []).map { ($0.name, $0.value ?? "") })
        XCTAssertEqual(q["client_id"], "scalvs")
        XCTAssertEqual(q["redirect_uri"], "https://scalvs.app/")
        XCTAssertEqual(q["code_challenge_method"], "S256")
        XCTAssertEqual(q["state"], "st")
        XCTAssertEqual(q["prompt"], "create")
    }

    func testAuthorizeURLSystemUsesReturnPage() {
        var architect = scalvs
        architect.clientId = "architect"
        architect.signIn = .system
        architect.returnURL = URL(string: "https://rchtch.app/cid-return.html?to=desktop")
        architect.callbackScheme = "architect"
        let req = CumulusID(product: architect).authorizeRequest(issuer: architect.issuers[0], home: architect.home, create: false)
        XCTAssertEqual(req.redirectURI.absoluteString, "https://rchtch.app/cid-return.html?to=desktop")
        XCTAssertFalse(req.url.absoluteString.contains("prompt="))
    }

    func testReturnDetection() {
        let req = CumulusID(product: scalvs).authorizeRequest(issuer: scalvs.issuers[0], home: scalvs.home, create: false, state: "abc")
        XCTAssertTrue(CumulusID.isReturn(URL(string: "https://scalvs.app/?code=c1&state=abc")!, for: req))
        XCTAssertTrue(CumulusID.isReturn(URL(string: "https://scalvs.app/?error=access_denied&state=abc")!, for: req))
        XCTAssertFalse(CumulusID.isReturn(URL(string: "https://scalvs.app/")!, for: req))
        XCTAssertFalse(CumulusID.isReturn(URL(string: "https://evil.example/?code=c1&state=abc")!, for: req))
        XCTAssertFalse(CumulusID.isReturn(URL(string: "https://id.cumuluscloud.app/?code=c1")!, for: req))
    }

    func testIssuerRoutes() {
        let cid = CumulusID(product: scalvs)
        XCTAssertEqual(cid.route(URL(string: "https://id.cumuluscloud.app/api/id/authorize?prompt=create")!), .authorize(create: true))
        XCTAssertEqual(cid.route(URL(string: "https://ru.id.cumuluscloud.app/api/id/authorize")!), .authorize(create: false))
        XCTAssertEqual(cid.route(URL(string: "https://id.cumuluscloud.app/api/id/end?token=x")!), .end)
        XCTAssertNil(cid.route(URL(string: "https://id.cumuluscloud.app/")!))
        XCTAssertNil(cid.route(URL(string: "https://scalvs.app/api/id/authorize")!))
    }

    func testOnlyOwnPagesMayUseIssuerRoutes() {
        var browser = scalvs
        browser.browser = true
        let cid = CumulusID(product: browser)
        func honours(_ scheme: String, _ host: String, main: Bool = true, fresh: Bool = false) -> Bool {
            cid.honoursRoute(sourceScheme: scheme, sourceHost: host, targetIsMain: main, nothingLoaded: fresh)
        }
        XCTAssertTrue(honours("https", "scalvs.app"))
        XCTAssertTrue(honours("https", "RU.scalvs.app"))
        XCTAssertFalse(honours("https", "evil.example"))
        XCTAssertFalse(honours("https", "id.cumuluscloud.app"))
        XCTAssertFalse(honours("http", "scalvs.app"))
        XCTAssertFalse(honours("https", "scalvs.app", main: false))
        // The app's own first load has no source origin; a later page without one is not trusted.
        XCTAssertTrue(honours("", "", fresh: true))
        XCTAssertFalse(honours("", ""))
    }

    func testTokenParsing() throws {
        let now = Date(timeIntervalSince1970: 1_000)
        let body = #"{"access_token":"tok","expires_in":120,"profile":{"email":"a@b.c","cid":"1"}}"#
        let s = try CumulusID.parseToken(Data(body.utf8), status: 200, now: now)
        XCTAssertEqual(s.token, "tok")
        XCTAssertEqual(s.until, now.addingTimeInterval(120))
        XCTAssertEqual(s.displayName, "a@b.c")
        XCTAssertTrue(s.isValid(at: now))
        XCTAssertFalse(s.isValid(at: now.addingTimeInterval(61)))
        XCTAssertThrowsError(try CumulusID.parseToken(Data(#"{"error":"invalid_grant"}"#.utf8), status: 400, now: now)) { error in
            XCTAssertEqual(error as? CumulusIDError, .server("invalid_grant"))
        }
    }

    func testTokenParsingRefusesUnsafeValues() throws {
        let now = Date(timeIntervalSince1970: 1_000)
        func parse(_ body: String, status: Int = 200) throws -> CumulusSession {
            try CumulusID.parseToken(Data(body.utf8), status: status, now: now)
        }
        // A token that could break the Authorization header is not a session.
        for bad in ["\"\"", #""a b""#, #""a\r\nx-evil: 1""#, #""t\u00f6k""#, "7", "\"\(String(repeating: "a", count: 4097))\""] {
            XCTAssertThrowsError(try parse("{\"access_token\":\(bad)}")) { error in
                XCTAssertEqual(error as? CumulusIDError, .server("Cumulus ID answered 200."))
            }
        }
        // The server's own text is never shown.
        XCTAssertThrowsError(try parse(#"{"error":"Call this number now"}"#, status: 400)) { error in
            XCTAssertEqual(error as? CumulusIDError, .server("Cumulus ID answered 400."))
        }
        // Only an object is kept as the profile.
        XCTAssertEqual(try parse(#"{"access_token":"tok","profile":["a@b.c"]}"#).profileJSON, "{}")
    }

    func testSignOutRevokesWhereTheSessionCameFrom() throws {
        let cid = CumulusID(product: scalvs)
        let main = scalvs.issuers[0]
        let mirror = scalvs.issuers[1]
        var session = CumulusSession(token: "t", profileJSON: "{}", until: Date(timeIntervalSince1970: 1_800_000_000), issuer: mirror)
        // Survives being saved and loaded, as after a relaunch.
        let loaded = try JSONDecoder().decode(CumulusSession.self, from: JSONEncoder().encode(session))
        XCTAssertEqual(cid.revocationIssuer(for: loaded, fallback: main), mirror)
        // The token is never sent to a server the product doesn't list.
        session.issuer = URL(string: "https://evil.example")!
        XCTAssertEqual(cid.revocationIssuer(for: session, fallback: main), main)
    }

    func testSessionSavedByAnOlderBuildStillLoads() throws {
        let old = Data(#"{"token":"t","profileJSON":"{}","until":800000000}"#.utf8)
        let session = try JSONDecoder().decode(CumulusSession.self, from: old)
        XCTAssertNil(session.issuer)
        let cid = CumulusID(product: scalvs)
        XCTAssertEqual(cid.revocationIssuer(for: session, fallback: scalvs.issuers[0]), scalvs.issuers[0])
    }

    func testTokenLifetime() throws {
        let now = Date(timeIntervalSince1970: 1_000)
        func seconds(_ expiresIn: String) throws -> TimeInterval {
            let body = "{\"access_token\":\"tok\",\"expires_in\":\(expiresIn)}"
            return try CumulusID.parseToken(Data(body.utf8), status: 200, now: now).until.timeIntervalSince(now)
        }
        XCTAssertEqual(try seconds("120"), 120)
        XCTAssertEqual(try seconds(#""120""#), 120)
        for bad in ["0", "-5", "true", "null", #""soon""#, #""inf""#] {
            XCTAssertEqual(try seconds(bad), 3600, bad)
        }
        XCTAssertEqual(try seconds("1000000000000"), 30 * 24 * 3600)
    }

    func testKeepsInApp() {
        XCTAssertTrue(scalvs.keepsInApp(URL(string: "https://scalvs.app/x")!))
        XCTAssertTrue(scalvs.keepsInApp(URL(string: "https://RU.scalvs.app/")!))
        XCTAssertFalse(scalvs.keepsInApp(URL(string: "https://example.com/")!))
        XCTAssertFalse(scalvs.keepsInApp(URL(string: "mailto:a@b.c")!))
    }

    func testOnlyOwnPagesOrAClickedLinkMayLaunchAnotherApp() {
        func may(_ address: String, from host: String = "example.com", scheme: String = "https",
                 main: Bool = true, link: Bool = false) -> Bool {
            scalvs.mayOpenExternally(
                URL(string: address)!, sourceScheme: scheme, sourceHost: host, sourceIsMain: main, linkActivated: link)
        }
        // Web addresses open in the system browser, as before.
        XCTAssertTrue(may("https://example.org/"))
        XCTAssertTrue(may("http://example.org/", main: false))
        // Another site: only a link in its main frame.
        XCTAssertTrue(may("mailto:a@b.c", link: true))
        XCTAssertFalse(may("tel:+15555550100"))
        XCTAssertFalse(may("someapp://run", main: false, link: true))
        // The product's own https pages may, but not the same host over http.
        XCTAssertTrue(may("someapp://run", from: "RU.scalvs.app"))
        XCTAssertFalse(may("someapp://run", from: "scalvs.app", scheme: "http"))
        // Never, whoever asks.
        for address in ["file:///etc/hosts", "smb://host/share", "data:text/html,x", "javascript:void(0)", "about:blank"] {
            XCTAssertFalse(may(address, from: "scalvs.app", link: true), address)
        }
    }

    func testDialogsFromOtherSitesAreNamedByTheirHost() {
        XCTAssertEqual(scalvs.dialogTitle(sourceScheme: "https", sourceHost: "RU.scalvs.app"), scalvs.name)
        XCTAssertEqual(scalvs.dialogTitle(sourceScheme: "https", sourceHost: "Example.com"), "example.com")
        // The product's host over plain http could be anyone on the network.
        XCTAssertEqual(scalvs.dialogTitle(sourceScheme: "http", sourceHost: "scalvs.app"), "scalvs.app")
        // A sandboxed frame or a data: page has no host.
        XCTAssertEqual(scalvs.dialogTitle(sourceScheme: "", sourceHost: ""), "A web page")
    }

    func testSignInIsRequiredUnlessOptional() {
        XCTAssertTrue(scalvs.requiresSignIn)
        var veil = scalvs
        veil.signInOptional = true
        XCTAssertFalse(veil.requiresSignIn)
    }

    func testBrowserKeepsEveryWebPageInApp() {
        var veil = scalvs
        veil.browser = true
        XCTAssertTrue(veil.keepsInApp(URL(string: "https://www.google.com/search?q=tor")!))
        XCTAssertTrue(veil.keepsInApp(URL(string: "http://example.com/")!))
        XCTAssertFalse(veil.keepsInApp(URL(string: "mailto:a@b.c")!))
        XCTAssertFalse(veil.keepsInApp(URL(string: "tel:+15555550100")!))
        XCTAssertFalse(scalvs.keepsInApp(URL(string: "https://www.google.com/search?q=tor")!))
    }

    func testVeilOpensStraightIntoTheBrowser() throws {
        // VEIL has no sign-in screen: it loads its start page, and Google's results stay in VEIL.
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../Apps/Veil/Product.json").standardizedFileURL
        let veil = try ProductConfig.decode(Data(contentsOf: file))
        XCTAssertFalse(veil.requiresSignIn)
        XCTAssertEqual(veil.browser, true)
        XCTAssertEqual(veil.home.absoluteString, "https://infinitumveil.app/start/")
        XCTAssertTrue(veil.keepsInApp(URL(string: "https://www.google.com/search?q=veil")!))
        XCTAssertFalse(veil.analytics)
    }

    func testSignOutInTheBrowserKeepsOtherSitesData() throws {
        let apps = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../Apps").standardizedFileURL
        let veil = try ProductConfig.decode(Data(contentsOf: apps.appendingPathComponent("Veil/Product.json")))
        for ours in ["infinitumveil.app", "cumuluscloud.app", "InfinitumVeil.app"] {
            XCTAssertTrue(veil.signOutClears(recordName: ours), ours)
        }
        for other in ["google.com", "veil.app", "notcumuluscloud.app", "infinitumveil.app.evil.example", ""] {
            XCTAssertFalse(veil.signOutClears(recordName: other), other)
        }
        // The other apps only ever show their own product: everything goes.
        let scalvs = try ProductConfig.decode(Data(contentsOf: apps.appendingPathComponent("Scalvs/Product.json")))
        XCTAssertTrue(scalvs.signOutClears(recordName: "google.com"))
    }

    func testOtherProductsKeepTheSignInScreen() throws {
        let apps = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../Apps").standardizedFileURL
        for name in ["Scalvs", "Metatron", "Architect", "Fabric", "FirmWallet", "Firmament", "VeilVPN"] {
            let p = try ProductConfig.decode(Data(contentsOf: apps.appendingPathComponent("\(name)/Product.json")))
            XCTAssertTrue(p.requiresSignIn, name)
            XCTAssertNotEqual(p.browser, true, name)
        }
    }

    func testSessionScriptIsScopedAndEscaped() {
        let s = CumulusSession(token: "t</script>", profileJSON: #"{"email":"a@b.c"}"#, until: Date(timeIntervalSince1970: 2))
        let script = Handoff.sessionScript(product: scalvs, session: s)
        XCTAssertTrue(script.contains(#""cumulus-id:scalvs""#))
        XCTAssertTrue(script.contains(#"["scalvs.app","ru.scalvs.app"]"#))
        XCTAssertFalse(script.contains("</script>"))
        XCTAssertTrue(script.contains(#""until":2000"#))
    }

    func testSessionScriptStoresTheSessionOnlyOnHTTPSProductPages() throws {
        let s = CumulusSession(token: "t", profileJSON: "{}", until: Date(timeIntervalSince1970: 2))
        let script = Handoff.sessionScript(product: scalvs, session: s)
        func stores(_ scheme: String, _ host: String) throws -> Bool {
            let js = try XCTUnwrap(JSContext())
            js.evaluateScript("var n = 0; var location = { protocol: '\(scheme):', host: '\(host)' }; var sessionStorage = { setItem: function () { n++; } };")
            js.evaluateScript(script)
            XCTAssertNil(js.exception)
            return js.evaluateScript("n").toInt32() == 1
        }
        XCTAssertTrue(try stores("https", "scalvs.app"))
        XCTAssertTrue(try stores("https", "ru.scalvs.app"))
        XCTAssertFalse(try stores("http", "scalvs.app"))
        XCTAssertFalse(try stores("https", "scalvs.app.evil.example"))
    }

    func testNoHandoffFragmentOverPlainHTTP() throws {
        var p = scalvs
        p.handoffFragment = true
        let s = CumulusSession(token: "t", profileJSON: "{}", until: Date(timeIntervalSince1970: 1))
        let plain = try XCTUnwrap(URL(string: "http://scalvs.app/"))
        XCTAssertEqual(Handoff.startURL(product: p, home: plain, session: s), plain)
    }

    func testHandoffFragment() throws {
        var p = scalvs
        let s = CumulusSession(token: "t", profileJSON: "{}", until: Date(timeIntervalSince1970: 1))
        XCTAssertEqual(Handoff.startURL(product: p, home: p.home, session: s), p.home)
        p.handoffFragment = true
        let url = Handoff.startURL(product: p, home: p.home, session: s)
        let fragment = try XCTUnwrap(url.fragment)
        XCTAssertTrue(fragment.hasPrefix("cid_handoff="))
        let data = try XCTUnwrap(Base64URL.decode(String(fragment.dropFirst("cid_handoff=".count))))
        let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(obj["token"] as? String, "t")
        XCTAssertEqual(url.path, "/")
    }

    func testPageViewPropertiesDropQueryAndFragment() {
        let props = ProductAnalytics.pageProperties(URL(string: "https://scalvs.app/a/b?email=x#tok")!)
        XCTAssertEqual(props?["[Amplitude] Page Location"], "https://scalvs.app/a/b")
        XCTAssertEqual(props?["[Amplitude] Page Path"], "/a/b")
        XCTAssertNil(ProductAnalytics.pageProperties(URL(string: "about:blank")!))
    }

    @MainActor
    func testAnalyticsOffWithoutKeyOrFlag() {
        XCTAssertFalse(ProductAnalytics(product: scalvs, apiKey: nil).isEnabled)
        XCTAssertFalse(ProductAnalytics(product: scalvs, apiKey: "$(AMPLITUDE_API_KEY)").isEnabled)
        var veil = scalvs
        veil.analytics = false
        XCTAssertFalse(ProductAnalytics(product: veil, apiKey: "0123456789abcdef").isEnabled)
    }

    @MainActor
    private func waitingModel() -> AppModel {
        let model = AppModel(product: scalvs)
        model.pending = model.cid.authorizeRequest(issuer: scalvs.issuers[0], home: scalvs.home, create: false, state: "st")
        model.busy = true
        return model
    }

    @MainActor
    func testStrayOpenURLLeavesSignInPending() {
        let model = waitingModel()
        for stray in ["scalvs://open", "https://scalvs.app/?code=x", "https://scalvs.app/?code=x&state=other", "https://scalvs.app/?error=no"] {
            model.handleOpenURL(URL(string: stray)!)
            XCTAssertEqual(model.pending?.state, "st", stray)
            XCTAssertTrue(model.busy, stray)
            XCTAssertNil(model.note, stray)
        }
        // The real answer (an error here, so nothing goes to the network) ends the attempt.
        model.handleOpenURL(URL(string: "https://scalvs.app/?error=access_denied&state=st")!)
        XCTAssertNil(model.pending)
        XCTAssertFalse(model.busy)
        XCTAssertEqual(model.note, "access_denied")
    }

    @MainActor
    func testDismissedSignInSheetFreesTheButtons() {
        let model = waitingModel()
        model.embeddedAuth = model.pending
        model.authSheetDismissed() // still up: nothing to do
        XCTAssertNotNil(model.pending)
        model.embeddedAuth = nil // swiped away
        model.authSheetDismissed()
        XCTAssertNil(model.pending)
        XCTAssertFalse(model.busy)

        // Closed because the code came back: the exchange keeps the app busy.
        model.busy = true
        model.authSheetDismissed()
        XCTAssertTrue(model.busy)
    }

    func testBundledProductFilesDecode() throws {
        // Every Apps/*/Product.json in the repo must decode and name a real client.
        let repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../Apps").standardizedFileURL
        let dirs = try FileManager.default.contentsOfDirectory(at: repo, includingPropertiesForKeys: nil)
        var count = 0
        for dir in dirs where FileManager.default.fileExists(atPath: dir.appendingPathComponent("Product.json").path) {
            let p = try ProductConfig.decode(Data(contentsOf: dir.appendingPathComponent("Product.json")))
            XCTAssertFalse(p.clientId.isEmpty, dir.lastPathComponent)
            XCTAssertEqual(p.home.scheme, "https", dir.lastPathComponent)
            XCTAssertFalse(p.issuers.isEmpty, dir.lastPathComponent)
            if p.signIn == .system {
                XCTAssertNotNil(p.returnURL, dir.lastPathComponent)
                XCTAssertNotNil(p.callbackScheme, dir.lastPathComponent)
            }
            count += 1
        }
        XCTAssertGreaterThan(count, 0)
    }
}
