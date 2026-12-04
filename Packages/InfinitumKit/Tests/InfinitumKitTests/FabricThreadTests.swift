import Foundation
@testable import InfinitumKit
import XCTest

final class FabricThreadTests: XCTestCase {
    private var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }

    /// 2023-11-14 22:13:20 UTC, a Tuesday.
    private let base = Date(timeIntervalSince1970: 1_700_000_000)

    private func msg(_ id: String, _ sender: String, at offset: TimeInterval, outgoing: Bool = false, state: FabricMessageState = .sent) -> FabricMessage {
        FabricMessage(id: id, senderId: sender, sentAt: base.addingTimeInterval(offset), isOutgoing: outgoing, state: state)
    }

    func testOrderedIsOldestFirstWithIdTieBreak() {
        let items = [
            msg("c", "u1", at: 50),
            msg("b", "u1", at: 10),
            msg("a", "u2", at: 10),
        ]
        XCTAssertEqual(FabricThread.ordered(items).map(\.id), ["a", "b", "c"])
    }

    func testConsecutiveMessagesFromSameSenderFormOneRun() {
        let items = [
            msg("1", "amy", at: 0),
            msg("2", "amy", at: 60),
            msg("3", "amy", at: 120),
        ]
        let runs = FabricThread.runs(items, calendar: utc)
        XCTAssertEqual(runs.count, 1)
        XCTAssertEqual(runs[0].messages.map(\.id), ["1", "2", "3"])
        XCTAssertEqual(runs[0].senderId, "amy")
        XCTAssertEqual(runs[0].firstId, "1")
    }

    func testSenderChangeStartsNewRun() {
        let items = [
            msg("1", "amy", at: 0),
            msg("2", "bob", at: 10),
            msg("3", "amy", at: 20),
        ]
        XCTAssertEqual(FabricThread.runs(items, calendar: utc).map { $0.messages.count }, [1, 1, 1])
    }

    func testLargeGapStartsNewRunWithDefaultFiveMinutes() {
        let items = [
            msg("1", "amy", at: 0),
            msg("2", "amy", at: 300),
            msg("3", "amy", at: 601),
        ]
        let runs = FabricThread.runs(items, calendar: utc)
        XCTAssertEqual(runs.map { $0.messages.map(\.id) }, [["1", "2"], ["3"]])
    }

    func testOutgoingAndIncomingFromSameSenderIdDoNotMerge() {
        let items = [
            msg("1", "me", at: 0, outgoing: true),
            msg("2", "me", at: 5, outgoing: false),
        ]
        XCTAssertEqual(FabricThread.runs(items, calendar: utc).count, 2)
    }

    func testFirstRunOfEachDayIsMarkedForSeparator() {
        // base is 22:13 UTC on 14 Nov; +60s stays on that day, +3h lands on 15 Nov at 01:13 UTC.
        let items = [
            msg("1", "amy", at: 0),
            msg("2", "amy", at: 60),
            msg("3", "amy", at: 60 * 60 * 3),
        ]
        let runs = FabricThread.runs(items, calendar: utc)
        XCTAssertEqual(runs.map { $0.messages.map(\.id) }, [["1", "2"], ["3"]])
        XCTAssertEqual(runs.map(\.startsNewDay), [true, true])
    }

    func testSameSenderAcrossMidnightIsSplitEvenWithinGap() {
        // 1_700_006_400 is exactly midnight UTC on 15 Nov; the two messages are 120s apart.
        let midnight = Date(timeIntervalSince1970: 1_700_006_400)
        let items = [
            FabricMessage(id: "x", senderId: "amy", sentAt: midnight.addingTimeInterval(-30), isOutgoing: false),
            FabricMessage(id: "y", senderId: "amy", sentAt: midnight.addingTimeInterval(90), isOutgoing: false),
        ]
        let runs = FabricThread.runs(items, calendar: utc, maxGap: 3600)
        XCTAssertEqual(runs.count, 2)
        XCTAssertEqual(runs.map(\.startsNewDay), [true, true])
    }

    func testEmptyInputGivesNoRuns() {
        XCTAssertTrue(FabricThread.runs([], calendar: utc).isEmpty)
    }

    func testLastOutgoingStateUsesNewestOutgoingMessage() {
        let items = [
            msg("1", "me", at: 0, outgoing: true, state: .read),
            msg("2", "amy", at: 10, outgoing: false, state: .sent),
            msg("3", "me", at: 20, outgoing: true, state: .delivered),
            msg("4", "amy", at: 30, outgoing: false, state: .sent),
        ]
        XCTAssertEqual(FabricThread.lastOutgoingState(items), .delivered)
    }

    func testLastOutgoingStateIsNilWithoutOutgoingMessages() {
        XCTAssertNil(FabricThread.lastOutgoingState([msg("1", "amy", at: 0)]))
        XCTAssertNil(FabricThread.lastOutgoingState([]))
    }

    func testStatusLabelsCoverEveryState() {
        XCTAssertEqual(FabricThread.statusLabel(for: .sending), "Sending")
        XCTAssertEqual(FabricThread.statusLabel(for: .sent), "Sent")
        XCTAssertEqual(FabricThread.statusLabel(for: .delivered), "Delivered")
        XCTAssertEqual(FabricThread.statusLabel(for: .read), "Read")
        XCTAssertEqual(FabricThread.statusLabel(for: .failed), "Not delivered")
        XCTAssertEqual(FabricMessageState.allCases.count, 5)
    }

    func testSummaryLine() {
        let items = [
            msg("1", "amy", at: 0),
            msg("2", "me", at: 1, outgoing: true, state: .failed),
            msg("3", "me", at: 2, outgoing: true, state: .failed),
        ]
        XCTAssertEqual(FabricThread.summary(of: items), "3 messages · 2 not delivered")
        XCTAssertEqual(FabricThread.summary(of: [msg("1", "amy", at: 0)]), "1 message")
        XCTAssertEqual(FabricThread.summary(of: []), "0 messages")
    }
}
