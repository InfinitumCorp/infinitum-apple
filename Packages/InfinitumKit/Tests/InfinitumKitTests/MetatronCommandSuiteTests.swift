import Foundation
@testable import InfinitumKit
import XCTest

final class MetatronCommandSuiteTests: XCTestCase {
    func testEveryModeHasCommands() {
        for mode in CommandSuiteMode.allCases {
            XCTAssertFalse(MetatronCommandSuite.commands(for: mode).isEmpty, "\(mode) has no commands")
        }
    }

    func testIdsAreUnique() {
        let ids = MetatronCommandSuite.items.map(\.id)
        XCTAssertEqual(Set(ids).count, ids.count)
    }

    func testEachModeOnlyReturnsItsOwnCommands() {
        for mode in CommandSuiteMode.allCases {
            let items = MetatronCommandSuite.commands(for: mode)
            XCTAssertTrue(items.allSatisfy { $0.mode == mode })
        }
    }

    func testEmptyAndWhitespaceQueriesReturnTheWholeMode() {
        let all = MetatronCommandSuite.commands(for: .business)
        XCTAssertEqual(MetatronCommandSuite.commands(for: .business, matching: ""), all)
        XCTAssertEqual(MetatronCommandSuite.commands(for: .business, matching: "   \n"), all)
    }

    func testQueryIsCaseInsensitive() {
        let hits = MetatronCommandSuite.commands(for: .business, matching: "PIPELINE")
        XCTAssertEqual(hits.map(\.id), ["business.pipeline"])
    }

    func testQueryIsDiacriticInsensitive() {
        let hits = MetatronCommandSuite.commands(for: .personal, matching: "todays")
        XCTAssertEqual(hits.map(\.id), ["personal.calendar"])
    }

    func testQueryNeverCrossesModes() {
        // "Team" exists only under Business; asking Home for it must find nothing.
        XCTAssertTrue(MetatronCommandSuite.commands(for: .home, matching: "team").isEmpty)
    }

    func testModeTitlesAreTheThreeLenses() {
        XCTAssertEqual(CommandSuiteMode.allCases.map(\.title), ["Home", "Business", "Personal"])
    }
}
