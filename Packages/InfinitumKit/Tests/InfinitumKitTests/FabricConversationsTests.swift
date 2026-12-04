import Foundation
@testable import InfinitumKit
import XCTest

final class FabricConversationsTests: XCTestCase {
    private let base = Date(timeIntervalSince1970: 1_700_000_000)

    private var sample: [FabricConversation] {
        [
            FabricConversation(id: "a", title: "Family", preview: "See you at 6", lastActivity: base.addingTimeInterval(100), unreadCount: 2),
            FabricConversation(id: "b", title: "Árbol plan", preview: "Draft attached", lastActivity: base.addingTimeInterval(300)),
            FabricConversation(id: "c", title: "Work", preview: "Meeting moved", lastActivity: base.addingTimeInterval(200), unreadCount: 3),
            FabricConversation(id: "d", title: "Old pin", preview: "", lastActivity: base, isPinned: true),
        ]
    }

    func testPinnedFirstThenMostRecent() {
        XCTAssertEqual(FabricConversations.ordered(sample).map(\.id), ["d", "b", "c", "a"])
    }

    func testTiesOrderByTitleThenId() {
        let same = base
        let items = [
            FabricConversation(id: "z", title: "beta", lastActivity: same),
            FabricConversation(id: "y", title: "Alpha", lastActivity: same),
            FabricConversation(id: "x", title: "Alpha", lastActivity: same),
        ]
        XCTAssertEqual(FabricConversations.ordered(items).map(\.id), ["x", "y", "z"])
    }

    func testUnreadOnlyFilter() {
        XCTAssertEqual(FabricConversations.visible(sample, unreadOnly: true).map(\.id), ["c", "a"])
    }

    func testSearchMatchesTitleAndPreviewIgnoringCaseAndDiacritics() {
        XCTAssertEqual(FabricConversations.visible(sample, matching: "arbol").map(\.id), ["b"])
        XCTAssertEqual(FabricConversations.visible(sample, matching: "MEETING").map(\.id), ["c"])
    }

    func testWhitespaceQueryMatchesEverything() {
        XCTAssertEqual(FabricConversations.visible(sample, matching: "   ").count, sample.count)
    }

    func testTotalUnreadSumsCounts() {
        XCTAssertEqual(FabricConversations.totalUnread(sample), 5)
        XCTAssertEqual(FabricConversations.totalUnread([]), 0)
    }

    func testNegativeUnreadIsClampedToZero() {
        let chat = FabricConversation(id: "n", title: "Neg", lastActivity: base, unreadCount: -4)
        XCTAssertEqual(chat.unreadCount, 0)
    }

    func testSummaryLine() {
        XCTAssertEqual(FabricConversations.summary(of: sample), "4 chats · 5 unread")
        XCTAssertEqual(FabricConversations.summary(of: []), "0 chats · no unread")
    }

    func testSummarySingularChat() {
        let one = [FabricConversation(id: "s", title: "Solo", lastActivity: base)]
        XCTAssertEqual(FabricConversations.summary(of: one), "1 chat · no unread")
    }
}
