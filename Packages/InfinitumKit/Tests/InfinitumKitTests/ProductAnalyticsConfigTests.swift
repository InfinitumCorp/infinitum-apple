import Foundation
@testable import InfinitumKit
import XCTest

/// Brief rule (Amplitude): page views and sessions only, US region, and the identifying switches off.
/// `ProductAnalytics.configuration` was written so each switch can be checked; these tests check them.
/// No test here starts the SDK or touches the network.
final class ProductAnalyticsConfigTests: XCTestCase {
    private func product(analytics: Bool) throws -> ProductConfig {
        let json = #"{"id":"x","name":"X","tagline":"t","clientId":"x","home":"https://x.example","analytics":\#(analytics)}"#
        return try ProductConfig.decode(Data(json.utf8))
    }

    @MainActor
    func testNoSDKWithoutAKey() throws {
        XCTAssertFalse(ProductAnalytics(product: try product(analytics: true), apiKey: nil).isEnabled)
        XCTAssertFalse(ProductAnalytics(product: try product(analytics: true), apiKey: "   ").isEnabled)
    }

    @MainActor
    func testNoSDKForAnUnexpandedBuildPlaceholder() throws {
        XCTAssertFalse(ProductAnalytics(product: try product(analytics: true), apiKey: "$(AMPLITUDE_API_KEY)").isEnabled)
    }

    @MainActor
    func testNoSDKWhenTheProductHasAnalyticsOff() throws {
        XCTAssertFalse(ProductAnalytics(product: try product(analytics: false), apiKey: "public-key").isEnabled)
    }

    @MainActor
    func testConfigurationIsUSRegionSessionsOnly() {
        let config = ProductAnalytics.configuration(apiKey: "public-key")
        XCTAssertEqual(config.serverZone, .US)
        XCTAssertEqual(config.autocapture, .sessions, "only session tracking; no forms, text or other autocapture")
        XCTAssertFalse(config.enableAutoCaptureRemoteConfig)
        XCTAssertFalse(config.enableDiagnostics)
    }

    @MainActor
    func testIdentifyingFieldsAreTurnedOff() {
        let options = ProductAnalytics.configuration(apiKey: "public-key").trackingOptions
        XCTAssertFalse(options.shouldTrackIpAddress(), "IP address")
        XCTAssertFalse(options.shouldTrackCity(), "city")
        XCTAssertFalse(options.shouldTrackDMA(), "DMA")
        XCTAssertFalse(options.shouldTrackCarrier(), "carrier")
        XCTAssertFalse(options.shouldTrackIDFV(), "IDFV")
    }

    @MainActor
    func testAdvertisingIDIsTurnedOff() {
        // Amplitude's COPPA control switch is what turns off the advertising id in the SDK.
        XCTAssertTrue(ProductAnalytics.configuration(apiKey: "public-key").enableCoppaControl)
    }

    func testPageViewKeepsDomainAndPathOnly() throws {
        let url = try XCTUnwrap(URL(string: "https://x.example/a/b?token=secret#frag"))
        let props = try XCTUnwrap(ProductAnalytics.pageProperties(url))
        XCTAssertEqual(props["[Amplitude] Page Domain"], "x.example")
        XCTAssertEqual(props["[Amplitude] Page Path"], "/a/b")
        XCTAssertEqual(props["[Amplitude] Page Location"], "https://x.example/a/b")
        XCTAssertFalse(props.values.contains { $0.contains("token") || $0.contains("frag") })
    }

    func testPageViewUsesRootPathWhenEmpty() throws {
        let url = try XCTUnwrap(URL(string: "https://x.example"))
        XCTAssertEqual(ProductAnalytics.pageProperties(url)?["[Amplitude] Page Path"], "/")
    }

    func testPageViewDropsNonWebSchemes() throws {
        XCTAssertNil(ProductAnalytics.pageProperties(try XCTUnwrap(URL(string: "file:///etc/passwd"))))
        XCTAssertNil(ProductAnalytics.pageProperties(try XCTUnwrap(URL(string: "javascript:alert(1)"))))
    }
}
