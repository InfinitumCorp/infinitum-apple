import Foundation
@testable import InfinitumKit
import XCTest

final class FirmWalletPortfolioTests: XCTestCase {
    private var sample: [WalletHolding] {
        [
            WalletHolding(id: "h1", symbol: "FIRM", name: "Firmament", amount: 100, unitPriceUSD: Decimal(string: "2.5")),
            WalletHolding(id: "h2", symbol: "SOL", name: "Solana", amount: 4, unitPriceUSD: 150),
            WalletHolding(id: "h3", symbol: "DUST", name: "Dust Token", amount: 1000, unitPriceUSD: Decimal(string: "0.0001")),
            WalletHolding(id: "h4", symbol: "NEW", name: "Newcomer Café", amount: 7, unitPriceUSD: nil),
        ]
    }

    func testValueIsAmountTimesPrice() {
        XCTAssertEqual(sample[0].valueUSD, 250)
        XCTAssertNil(sample[3].valueUSD)
    }

    func testTotalIgnoresUnpricedHoldings() {
        // 250 + 600 + 0.1
        XCTAssertEqual(FirmWalletPortfolio.totalUSD(sample), Decimal(string: "850.1"))
        XCTAssertEqual(FirmWalletPortfolio.totalUSD([]), 0)
    }

    func testAllocationsAreLargestFirstAndSkipUnpriced() {
        let rows = FirmWalletPortfolio.allocations(sample)
        XCTAssertEqual(rows.map(\.holding.symbol), ["SOL", "FIRM", "DUST"])
    }

    func testAllocationPercentagesSumToHundred() throws {
        let rows = FirmWalletPortfolio.allocations(sample)
        let sum = rows.reduce(Decimal(0)) { $0 + $1.percentOfTotal }
        let delta = abs(NSDecimalNumber(decimal: sum).doubleValue - 100)
        XCTAssertLessThan(delta, 0.000001)
        let sol = try XCTUnwrap(rows.first)
        XCTAssertEqual(NSDecimalNumber(decimal: sol.percentOfTotal).doubleValue, 600 * 100 / 850.1, accuracy: 0.001)
    }

    func testHideBelowDropsDustFromListOnly() {
        let rows = FirmWalletPortfolio.allocations(sample, hideBelowUSD: 1)
        XCTAssertEqual(rows.map(\.holding.symbol), ["SOL", "FIRM"])
        // Dust still counts toward the total, so shares stay honest.
        let sol = rows.first
        XCTAssertEqual(NSDecimalNumber(decimal: sol?.percentOfTotal ?? 0).doubleValue, 600 * 100 / 850.1, accuracy: 0.001)
    }

    func testTiesBreakBySymbol() {
        let tied = [
            WalletHolding(id: "b", symbol: "BBB", name: "B", amount: 1, unitPriceUSD: 5),
            WalletHolding(id: "a", symbol: "AAA", name: "A", amount: 1, unitPriceUSD: 5),
        ]
        XCTAssertEqual(FirmWalletPortfolio.allocations(tied).map(\.holding.symbol), ["AAA", "BBB"])
    }

    func testNoPricedHoldingsGivesNoAllocations() {
        let unpriced = [WalletHolding(id: "x", symbol: "X", name: "X", amount: 1, unitPriceUSD: nil)]
        XCTAssertTrue(FirmWalletPortfolio.allocations(unpriced).isEmpty)
    }

    func testSearchMatchesSymbolOrNameIgnoringCaseAndDiacritics() {
        XCTAssertEqual(FirmWalletPortfolio.search(sample, matching: "sol").map(\.id), ["h2"])
        XCTAssertEqual(FirmWalletPortfolio.search(sample, matching: "cafe").map(\.id), ["h4"])
        XCTAssertEqual(FirmWalletPortfolio.search(sample, matching: "  ").count, sample.count)
    }

    func testUnpricedCount() {
        XCTAssertEqual(FirmWalletPortfolio.unpricedCount(sample), 1)
    }

    func testFormatUSDUsesGroupingAndTwoDecimals() {
        XCTAssertEqual(FirmWalletPortfolio.formatUSD(Decimal(string: "1234.5")!), "$1,234.50")
        XCTAssertEqual(FirmWalletPortfolio.formatUSD(0), "$0.00")
    }

    func testSummaryLine() {
        XCTAssertEqual(FirmWalletPortfolio.summary(of: sample), "4 tokens · $850.10 · 1 unpriced")
        let single = [WalletHolding(id: "s", symbol: "S", name: "S", amount: 2, unitPriceUSD: 3)]
        XCTAssertEqual(FirmWalletPortfolio.summary(of: single), "1 token · $6.00")
    }
}
