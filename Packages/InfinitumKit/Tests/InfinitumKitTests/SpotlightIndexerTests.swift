import CoreSpotlight
import XCTest
@testable import InfinitumKit

final class SpotlightIndexerTests: XCTestCase {
    private let product = ProductConfig(
        id: "firm-wallet", name: "$FIRM Wallet™", tagline: "Self-custody wallet.",
        clientId: "firm-wallet", home: URL(string: "https://firmwallet.app")!
    )

    func testItemUsesThePublicEntryIdentifiers() {
        let item = SpotlightIndexer.item(for: product)
        XCTAssertEqual(item.uniqueIdentifier, "app.infinitum.firm-wallet")
        XCTAssertEqual(item.domainIdentifier, "app.infinitum.firm-wallet")
    }

    func testAttributesCarryOnlyTheProductEntry() {
        let entry = SpotlightEntry(product: product)
        let attributes = SpotlightIndexer.attributes(for: entry)
        XCTAssertEqual(attributes.title, "$FIRM Wallet™")
        XCTAssertEqual(attributes.displayName, "$FIRM Wallet™")
        XCTAssertEqual(attributes.contentDescription, "Self-custody wallet.")
        XCTAssertEqual(attributes.contentURL, URL(string: "https://firmwallet.app"))
        XCTAssertEqual(attributes.keywords, entry.keywords)
    }

    func testAttributesHaveNoAccountOrSessionFields() {
        // Only public product fields are set. Nothing about a user, a session or a private page.
        let attributes = SpotlightIndexer.attributes(for: SpotlightEntry(product: product))
        XCTAssertNil(attributes.authorNames)
        XCTAssertNil(attributes.emailAddresses)
        XCTAssertNil(attributes.phoneNumbers)
        XCTAssertNil(attributes.creator)
    }
}
