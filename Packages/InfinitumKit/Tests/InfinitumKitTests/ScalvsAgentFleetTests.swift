import Foundation
@testable import InfinitumKit
import XCTest

final class ScalvsAgentFleetTests: XCTestCase {
    private let sample: [ScalvsAgent] = [
        ScalvsAgent(id: "a1", name: "Researcher", role: "Research and sources", status: .running, completedTasks: 12),
        ScalvsAgent(id: "a2", name: "Écrivain", role: "Writes copy", status: .waiting, completedTasks: 4),
        ScalvsAgent(id: "a3", name: "Coder", role: "Writes code", status: .failed, completedTasks: 0),
        ScalvsAgent(id: "a4", name: "Seller", role: "Outreach and sales", status: .paused, completedTasks: 7),
        ScalvsAgent(id: "a5", name: "Analyst", role: "Data review", status: .running, completedTasks: 3),
    ]

    func testCountsIncludeEveryStateEvenWhenZero() {
        let counts = ScalvsAgentFleet.counts(of: sample)
        XCTAssertEqual(counts[.running], 2)
        XCTAssertEqual(counts[.waiting], 1)
        XCTAssertEqual(counts[.failed], 1)
        XCTAssertEqual(counts[.paused], 1)
        XCTAssertEqual(ScalvsAgentFleet.counts(of: []).count, ScalvsAgentStatus.allCases.count)
    }

    func testFailedAgentsSortFirstThenRunningWaitingPaused() {
        let ordered = ScalvsAgentFleet.monitor(sample).map(\.status)
        XCTAssertEqual(ordered, [.failed, .running, .running, .waiting, .paused])
    }

    func testSameStatusSortsByNameDiacriticInsensitive() {
        let names = ScalvsAgentFleet.monitor(sample).filter { $0.status == .running }.map(\.name)
        XCTAssertEqual(names, ["Analyst", "Researcher"])
    }

    func testStatusFilterKeepsOnlyThatState() {
        let hits = ScalvsAgentFleet.monitor(sample, status: .paused)
        XCTAssertEqual(hits.map(\.id), ["a4"])
    }

    func testQueryMatchesNameAndRoleCaseAndDiacriticInsensitive() {
        XCTAssertEqual(ScalvsAgentFleet.monitor(sample, matching: "ecrivain").map(\.id), ["a2"])
        XCTAssertEqual(ScalvsAgentFleet.monitor(sample, matching: "SALES").map(\.id), ["a4"])
    }

    func testBlankQueryReturnsWholeFleet() {
        XCTAssertEqual(ScalvsAgentFleet.monitor(sample, matching: "  \n").count, sample.count)
    }

    func testCompletedTasksNeverNegative() {
        let agent = ScalvsAgent(id: "x", name: "X", role: "Y", status: .running, completedTasks: -5)
        XCTAssertEqual(agent.completedTasks, 0)
    }

    func testSummaryListsOnlyNonZeroStatesInMonitoringOrder() {
        XCTAssertEqual(ScalvsAgentFleet.summary(of: sample), "1 failed · 2 running · 1 waiting · 1 paused")
        let runningOnly = [sample[0]]
        XCTAssertEqual(ScalvsAgentFleet.summary(of: runningOnly), "1 running")
    }

    func testEmptyFleetSummary() {
        XCTAssertEqual(ScalvsAgentFleet.summary(of: []), "No agents")
    }
}
