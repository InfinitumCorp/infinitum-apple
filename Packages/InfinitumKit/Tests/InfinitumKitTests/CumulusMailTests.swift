import Foundation
@testable import InfinitumKit
import XCTest

final class CumulusMailTests: XCTestCase {
    private let base = Date(timeIntervalSince1970: 1_700_000_000)

    private var sample: [MailMessage] {
        [
            MailMessage(id: "m1", sender: "Anna Petrova", subject: "Quarterly report", receivedAt: base, isUnread: true),
            MailMessage(id: "m2", sender: "Billing", subject: "Invoice café", receivedAt: base.addingTimeInterval(3600), isStarred: true),
            MailMessage(id: "m3", sender: "Cumulus", subject: "Welcome", receivedAt: base.addingTimeInterval(-3600), isUnread: true, isStarred: true),
            MailMessage(id: "m4", sender: "Newsletter", subject: "Weekly digest", receivedAt: base.addingTimeInterval(7200)),
        ]
    }

    func testNewestFirst() {
        XCTAssertEqual(CumulusMail.ordered(sample).map(\.id), ["m4", "m2", "m1", "m3"])
    }

    func testEqualTimestampsFallBackToId() {
        let same = [
            MailMessage(id: "b", sender: "X", subject: "s", receivedAt: base),
            MailMessage(id: "a", sender: "Y", subject: "s", receivedAt: base),
        ]
        XCTAssertEqual(CumulusMail.ordered(same).map(\.id), ["a", "b"])
    }

    func testUnreadFilter() {
        XCTAssertEqual(CumulusMail.visible(sample, filter: .unread).map(\.id), ["m1", "m3"])
    }

    func testStarredFilter() {
        XCTAssertEqual(CumulusMail.visible(sample, filter: .starred).map(\.id), ["m2", "m3"])
    }

    func testSearchMatchesSenderOrSubjectIgnoringCaseAndDiacritics() {
        XCTAssertEqual(CumulusMail.visible(sample, matching: "PETROVA").map(\.id), ["m1"])
        XCTAssertEqual(CumulusMail.visible(sample, matching: "cafe").map(\.id), ["m2"])
        XCTAssertEqual(CumulusMail.visible(sample, matching: "digest").map(\.id), ["m4"])
    }

    func testFilterAndSearchCombine() {
        XCTAssertEqual(CumulusMail.visible(sample, filter: .unread, matching: "welcome").map(\.id), ["m3"])
        XCTAssertTrue(CumulusMail.visible(sample, filter: .starred, matching: "digest").isEmpty)
    }

    func testWhitespaceQueryMatchesEverything() {
        XCTAssertEqual(CumulusMail.visible(sample, matching: "   ").count, sample.count)
    }

    func testUnreadCount() {
        XCTAssertEqual(CumulusMail.unreadCount(sample), 2)
        XCTAssertEqual(CumulusMail.unreadCount([]), 0)
    }

    func testPreviewCollapsesWhitespace() {
        XCTAssertEqual(CumulusMail.preview(of: "Hello\n\n  there\tfriend"), "Hello there friend")
    }

    func testPreviewCutsAtWordBoundaryWithEllipsis() {
        let text = "The quick brown fox jumps over the lazy dog"
        XCTAssertEqual(CumulusMail.preview(of: text, limit: 20), "The quick brown fox…")
    }

    func testPreviewKeepsShortBodyWithoutEllipsis() {
        XCTAssertEqual(CumulusMail.preview(of: "Short", limit: 90), "Short")
    }

    func testPreviewWithoutSpacesIsHardCut() {
        XCTAssertEqual(CumulusMail.preview(of: "abcdefghij", limit: 4), "abcd…")
    }

    func testPreviewZeroLimitIsEmpty() {
        XCTAssertEqual(CumulusMail.preview(of: "anything", limit: 0), "")
    }

    func testSummaryPluralisation() {
        XCTAssertEqual(CumulusMail.summary(of: sample), "4 messages · 2 unread")
        XCTAssertEqual(CumulusMail.summary(of: [sample[0]]), "1 message · 1 unread")
        XCTAssertEqual(CumulusMail.summary(of: []), "0 messages · 0 unread")
    }
}
