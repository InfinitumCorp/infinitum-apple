import AuthenticationServices
import Foundation
import SwiftUI
import WebKit
#if os(iOS)
import UIKit
#else
import AppKit
#endif

/// App state: the Cumulus ID session, sign-in in progress, and which web origin is in use.
@MainActor
public final class AppModel: ObservableObject {
    public let product: ProductConfig
    public let cid: CumulusID
    public let analytics: ProductAnalytics

    @Published public private(set) var session: CumulusSession?
    @Published public var note: String?
    @Published public private(set) var busy = false
    /// Embedded mode: the sign-in sheet is up while this is set.
    @Published public var embeddedAuth: AuthRequest?
    /// The web origin in use: `home`, or a mirror after `home` failed to load.
    @Published public private(set) var home: URL
    /// The Google and Apple choices that Cumulus ID lists (store rules, section 1). Empty until
    /// `refreshProviders` gets an answer, and empty on any failure, so no choice is offered by default.
    @Published public private(set) var offeredProviders: [SignInProvider] = []

    private let store: SessionStoring
    /// The clock used for session expiry; tests pass a fixed date.
    private let now: () -> Date
    /// The network used for the token exchange and sign-out; tests pass a stubbed session.
    private let urlSession: URLSession
    private var pending: AuthRequest?
    private var issuer: URL
    private var webAuth: SystemSignInSheet?
    /// Builds the system sign-in sheet. The default opens an `ASWebAuthenticationSession`; tests
    /// replace it, since the real sheet needs a window and a browser.
    var makeSystemSheet: SystemSheetFactory

    /// `store` defaults to the Keychain; tests pass an in-memory store. `now` defaults to the system clock.
    /// `urlSession` defaults to `.shared`; tests pass a stubbed session.
    public init(product: ProductConfig, bundle: Bundle = .main, store: SessionStoring? = nil,
                now: @escaping () -> Date = { Date() }, urlSession: URLSession = .shared) {
        self.product = product
        self.cid = CumulusID(product: product)
        self.home = product.home
        self.issuer = product.issuers.first ?? URL(string: "https://id.cumuluscloud.app")!
        self.store = store ?? SessionStore(service: (bundle.bundleIdentifier ?? "app.infinitum.\(product.id)") + ".cumulus-id")
        self.now = now
        self.urlSession = urlSession
        self.makeSystemSheet = AppModel.browserSheet(anchor: AnchorProvider())
        let key = bundle.object(forInfoDictionaryKey: "AmplitudeAPIKey") as? String
        self.analytics = ProductAnalytics(product: product, apiKey: key)
        if let saved = self.store.load(), saved.isValid(at: now()) {
            session = saved
        } else {
            self.store.clear()
        }
    }

    // MARK: Sign in

    /// Loads the providers Cumulus ID lists at the current issuer into `offeredProviders`.
    /// Any failure leaves the list empty, so the sign-in screen never offers a choice unasked.
    public func refreshProviders() async {
        offeredProviders = await cid.providers(issuer: issuer, session: urlSession)
    }

    /// "Sign in with Cumulus ID" (create: false) or "Create a Cumulus ID" (create: true). A new
    /// Cumulus ID comes straight back here signed in.
    public func signIn(create: Bool) {
        guard !busy else { return }
        busy = true
        note = nil
        Task { await begin(create: create) }
    }

    private func begin(create: Bool) async {
        issuer = await cid.reachableIssuer(session: urlSession)
        let request = cid.authorizeRequest(issuer: issuer, home: home, create: create)
        expect(request)
        switch product.signIn {
        case .embedded:
            embeddedAuth = request
        case .system:
            guard let scheme = product.callbackScheme else {
                fail("This app has no sign-in return address.")
                return
            }
            let sheet = makeSystemSheet(request.url, scheme) { [weak self] url, error in
                Task { @MainActor in self?.finishSystem(url: url, error: error) }
            }
            webAuth = sheet
            if !sheet.start() { fail("Sign-in could not start. Please try again.") }
        }
    }

    /// The default sheet factory: an `ASWebAuthenticationSession` attached to `anchor`.
    static func browserSheet(anchor: AnchorProvider) -> SystemSheetFactory {
        { url, scheme, finished in
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme, completionHandler: finished)
            session.presentationContextProvider = anchor
            session.prefersEphemeralWebBrowserSession = false
            return session
        }
    }

    /// Records the request that the next callback must answer. `begin` calls it. Tests call it
    /// directly, which skips the issuer probe and the browser.
    func expect(_ request: AuthRequest) {
        pending = request
    }

    /// The system sheet has ended: a callback URL, a cancel, or an error. Tests call it directly
    /// with the outcome, since the sheet itself needs a window.
    func finishSystem(url: URL?, error: Error?) {
        webAuth = nil
        if let url {
            handleCallback(url)
        } else if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
            pending = nil
            busy = false
        } else {
            fail(error?.localizedDescription ?? "Sign-in was cancelled.")
        }
    }

    /// The code coming back: from the embedded sheet, the system sheet, or `onOpenURL`.
    public func handleCallback(_ url: URL) {
        guard let request = pending else { return }
        pending = nil
        embeddedAuth = nil
        let code: String
        switch CumulusID.checkCallback(url, expectedState: request.state) {
        case .success(let value):
            code = value
        case .failure(let error):
            fail(error.localizedDescription)
            return
        }
        Task {
            do {
                let signedIn = try await cid.exchange(code: code, request: request, session: urlSession)
                store.save(signedIn)
                session = signedIn
                busy = false
            } catch {
                fail("Sign-in failed: \(error.localizedDescription)")
            }
        }
    }

    public func cancelSignIn() {
        pending = nil
        embeddedAuth = nil
        webAuth?.cancel()
        webAuth = nil
        busy = false
    }

    private func fail(_ message: String) {
        pending = nil
        embeddedAuth = nil
        busy = false
        note = message
    }

    // MARK: Session

    /// Signs out here and at Cumulus ID, and clears the web app's stored data.
    /// The returned task finishes when the Cumulus ID call has ended; callers may ignore it.
    @discardableResult
    public func signOut(note: String? = "Signed out.") -> Task<Void, Never> {
        let old = session
        session = nil
        store.clear()
        self.note = note
        let issuer = self.issuer
        let cid = self.cid
        let urlSession = self.urlSession
        let remote = Task {
            if let old { await cid.signOut(old, issuer: issuer, session: urlSession) }
        }
        let store = WKWebsiteDataStore.default()
        store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {}
        return remote
    }

    /// The in-app Delete account (store rules, section 2). Deletes the Cumulus ID account at
    /// `product.accountDeletionAPI`, then signs out here. On failure the session is kept and the
    /// note says why. Does nothing without an endpoint or a session.
    public func deleteAccount() async {
        guard let current = session, let endpoint = product.accountDeletionAPI else { return }
        do {
            try await cid.deleteAccount(current, endpoint: endpoint, session: urlSession)
        } catch {
            note = "Your account could not be deleted: \(error.localizedDescription)"
            return
        }
        signOut(note: "Your account was deleted.")
    }

    /// Called when the app comes forward: an expired session goes back to the sign-in screen.
    public func checkSession() {
        if let s = session, !s.isValid(at: now()) {
            signOut(note: "Your session ended. Please sign in again.")
        }
    }

    // MARK: Web origin

    /// The main page failed to load. Returns true when a mirror is next to try.
    public func tryNextMirror() -> Bool {
        guard let next = product.nextOrigin(after: home) else { return false }
        home = next
        return true
    }

    public func resetOrigin() {
        home = product.home
    }

    // MARK: Opening things outside the app

    public static func openExternally(_ url: URL) {
        #if os(iOS)
        UIApplication.shared.open(url)
        #else
        NSWorkspace.shared.open(url)
        #endif
    }
}

/// The system sign-in sheet as `AppModel` drives it. `ASWebAuthenticationSession` conforms.
protocol SystemSignInSheet: AnyObject {
    func start() -> Bool
    func cancel()
}

extension ASWebAuthenticationSession: SystemSignInSheet {}

/// Makes a sheet for `url` that returns to `scheme`; `finished` gets the outcome, as the session's completion does.
typealias SystemSheetFactory = (_ url: URL, _ scheme: String,
                                _ finished: @escaping (URL?, Error?) -> Void) -> SystemSignInSheet

/// The window the system sign-in sheet attaches to.
final class AnchorProvider: NSObject, ASWebAuthenticationPresentationContextProviding {
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            #if os(iOS)
            let windows = UIApplication.shared.connectedScenes
                .compactMap { $0 as? UIWindowScene }
                .flatMap(\.windows)
            return windows.first(where: \.isKeyWindow) ?? windows.first ?? ASPresentationAnchor()
            #else
            return NSApp.keyWindow ?? NSApp.windows.first ?? ASPresentationAnchor()
            #endif
        }
    }
}
