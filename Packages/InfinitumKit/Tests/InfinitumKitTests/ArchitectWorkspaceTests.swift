import Foundation
@testable import InfinitumKit
import XCTest

final class ArchitectWorkspaceTests: XCTestCase {
    private let sample: [ArchitectTask] = [
        ArchitectTask(id: "a", title: "Draft plan", detail: "Outline the sprint", state: .queued, priority: 1),
        ArchitectTask(id: "b", title: "Ship build", detail: "Upload to review", state: .running, priority: 0),
        ArchitectTask(id: "c", title: "Fix signing", detail: "Certificate expired", state: .blocked, priority: 5),
        ArchitectTask(id: "d", title: "Write notes", detail: "Café summary", state: .done, priority: 9),
        ArchitectTask(id: "e", title: "Review diff", detail: "Check the pull request", state: .running, priority: 3),
        ArchitectTask(id: "f", title: "Plan review", detail: "Book a slot", state: .queued, priority: 1),
    ]

    func testCountsIncludeEveryStateEvenWhenEmpty() {
        let counts = ArchitectWorkspace.counts(of: [])
        XCTAssertEqual(counts.count, ArchitectTaskState.allCases.count)
        XCTAssertTrue(counts.values.allSatisfy { $0 == 0 })
    }

    func testCountsTallyEachState() {
        let counts = ArchitectWorkspace.counts(of: sample)
        XCTAssertEqual(counts[.running], 2)
        XCTAssertEqual(counts[.blocked], 1)
        XCTAssertEqual(counts[.queued], 2)
        XCTAssertEqual(counts[.done], 1)
    }

    func testSummaryReadsInStateOrder() {
        XCTAssertEqual(
            ArchitectWorkspace.summary(of: sample),
            "Running 2 · Blocked 1 · Queued 2 · Done 1"
        )
    }

    func testOrderingPutsActiveWorkFirstThenPriorityThenInputOrder() {
        let ids = ArchitectWorkspace.ordered(sample).map(\.id)
        // running: e (priority 3) before b (priority 0); blocked: c; queued: a and f tie on priority, so input order keeps a first; done: d.
        XCTAssertEqual(ids, ["e", "b", "c", "a", "f", "d"])
    }

    func testOrderingDoesNotLoseOrDuplicateTasks() {
        let ordered = ArchitectWorkspace.ordered(sample)
        XCTAssertEqual(ordered.count, sample.count)
        XCTAssertEqual(Set(ordered.map(\.id)), Set(sample.map(\.id)))
    }

    func testStateFilterKeepsOnlyThatState() {
        let running = ArchitectWorkspace.tasks(sample, state: .running)
        XCTAssertEqual(running.map(\.id), ["e", "b"])
        XCTAssertTrue(running.allSatisfy { $0.state == .running })
    }

    func testEmptyAndWhitespaceQueriesReturnEverything() {
        XCTAssertEqual(ArchitectWorkspace.tasks(sample, matching: "").count, sample.count)
        XCTAssertEqual(ArchitectWorkspace.tasks(sample, matching: "  \n").count, sample.count)
    }

    func testQueryMatchesTitleAndDetailCaseAndDiacriticInsensitively() {
        XCTAssertEqual(ArchitectWorkspace.tasks(sample, matching: "SHIP").map(\.id), ["b"])
        XCTAssertEqual(ArchitectWorkspace.tasks(sample, matching: "cafe").map(\.id), ["d"])
        XCTAssertEqual(ArchitectWorkspace.tasks(sample, matching: "pull request").map(\.id), ["e"])
    }

    func testQueryAndStateFilterCombine() {
        let result = ArchitectWorkspace.tasks(sample, state: .queued, matching: "plan")
        // Both queued tasks have priority 1, so input order decides: "a" then "f".
        XCTAssertEqual(result.map(\.id), ["a", "f"])
        XCTAssertTrue(result.allSatisfy { $0.state == .queued })
    }

    func testEmptyWorkspaceSummaryIsAllZeros() {
        XCTAssertEqual(
            ArchitectWorkspace.summary(of: []),
            "Running 0 · Blocked 0 · Queued 0 · Done 0"
        )
    }
}
