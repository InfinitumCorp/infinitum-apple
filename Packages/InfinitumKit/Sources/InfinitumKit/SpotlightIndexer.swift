import CoreSpotlight
import Foundation
import os
import UniformTypeIdentifiers

/// Adds each product's public entry (name, tagline, home page) to the system Spotlight index, so
/// people can find an Infinitum app by searching on their device. Only `SpotlightEntry` is indexed:
/// no user page, no account data, and nothing from the web view. Indexing runs signed out too.
public enum SpotlightIndexer {
    private static let log = Logger(subsystem: "app.infinitum", category: "spotlight")

    /// The searchable attributes for an entry. Pure mapping, so it is tested without the index.
    public static func attributes(for entry: SpotlightEntry) -> CSSearchableItemAttributeSet {
        let attributes = CSSearchableItemAttributeSet(contentType: UTType.url)
        attributes.title = entry.title
        attributes.displayName = entry.title
        attributes.contentDescription = entry.contentDescription
        attributes.keywords = entry.keywords
        attributes.contentURL = entry.contentURL
        return attributes
    }

    /// The searchable item for a product, built from its public entry.
    public static func item(for product: ProductConfig) -> CSSearchableItem {
        let entry = SpotlightEntry(product: product)
        return CSSearchableItem(
            uniqueIdentifier: entry.uniqueIdentifier,
            domainIdentifier: entry.domainIdentifier,
            attributeSet: attributes(for: entry)
        )
    }

    /// Replaces this product's Spotlight entry. Failures are logged and never block the app.
    public static func index(product: ProductConfig) {
        CSSearchableIndex.default().indexSearchableItems([item(for: product)]) { error in
            if let error {
                log.error("Spotlight indexing failed: \(error.localizedDescription, privacy: .public)")
            }
        }
    }

    /// Removes this product's entry, e.g. when a build no longer ships it.
    public static func remove(product: ProductConfig) {
        let entry = SpotlightEntry(product: product)
        CSSearchableIndex.default().deleteSearchableItems(withIdentifiers: [entry.uniqueIdentifier]) { error in
            if let error {
                log.error("Spotlight removal failed: \(error.localizedDescription, privacy: .public)")
            }
        }
    }
}
