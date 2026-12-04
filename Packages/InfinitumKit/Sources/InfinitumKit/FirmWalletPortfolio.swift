import Foundation

/// One token balance shown in the $FIRM Wallet portfolio list.
public struct WalletHolding: Identifiable, Equatable, Sendable {
    public let id: String
    public let symbol: String
    public let name: String
    /// Amount held, in whole tokens.
    public let amount: Decimal
    /// Price per token in USD. Nil when no price is known yet.
    public let unitPriceUSD: Decimal?

    public init(
        id: String,
        symbol: String,
        name: String,
        amount: Decimal,
        unitPriceUSD: Decimal?
    ) {
        self.id = id
        self.symbol = symbol
        self.name = name
        self.amount = amount
        self.unitPriceUSD = unitPriceUSD
    }

    /// Value in USD, or nil when the price is unknown.
    public var valueUSD: Decimal? {
        guard let unitPriceUSD else { return nil }
        return amount * unitPriceUSD
    }
}

/// A holding with its share of the portfolio, ready for a list row.
public struct WalletAllocation: Identifiable, Equatable, Sendable {
    public let holding: WalletHolding
    public let valueUSD: Decimal
    /// Share of the priced total, from 0 to 100.
    public let percentOfTotal: Decimal

    public var id: String { holding.id }
}

/// Pure, UI-free model for the $FIRM Wallet portfolio: totals, allocation, ordering,
/// dust hiding, search and a summary line. It only reads balances; it never signs or moves funds.
public enum FirmWalletPortfolio {
    /// Total USD value of all holdings with a known price. Holdings with no price add nothing.
    public static func totalUSD(_ holdings: [WalletHolding]) -> Decimal {
        holdings.reduce(Decimal(0)) { $0 + ($1.valueUSD ?? 0) }
    }

    /// Allocation rows for priced holdings, largest value first.
    /// Ties are broken by symbol so the order is stable. Holdings without a price are left out.
    /// Percentages are computed against the priced total and sum to 100 (within rounding).
    /// Holdings worth less than `hideBelowUSD` are dropped, so dust does not clutter the list.
    public static func allocations(
        _ holdings: [WalletHolding],
        hideBelowUSD: Decimal = 0
    ) -> [WalletAllocation] {
        let priced: [(WalletHolding, Decimal)] = holdings.compactMap { holding in
            guard let value = holding.valueUSD else { return nil }
            return (holding, value)
        }
        let total = priced.reduce(Decimal(0)) { $0 + $1.1 }
        guard total > 0 else { return [] }

        return priced
            .filter { $0.1 >= hideBelowUSD }
            .sorted { lhs, rhs in
                if lhs.1 != rhs.1 { return lhs.1 > rhs.1 }
                if lhs.0.symbol != rhs.0.symbol { return lhs.0.symbol < rhs.0.symbol }
                return lhs.0.id < rhs.0.id
            }
            .map { holding, value in
                WalletAllocation(
                    holding: holding,
                    valueUSD: value,
                    percentOfTotal: value * 100 / total
                )
            }
    }

    /// Holdings narrowed by a search over symbol and name. The search is case- and
    /// diacritic-insensitive. A whitespace-only query matches everything.
    public static func search(_ holdings: [WalletHolding], matching query: String) -> [WalletHolding] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !needle.isEmpty else { return holdings }
        return holdings.filter { holding in
            contains(holding.symbol, needle) || contains(holding.name, needle)
        }
    }

    /// Number of holdings that have no price yet. Shown as a hint, never added to the total.
    public static func unpricedCount(_ holdings: [WalletHolding]) -> Int {
        holdings.filter { $0.unitPriceUSD == nil }.count
    }

    /// One line for a header, for example "3 tokens · $1,234.50 · 1 unpriced".
    /// The dollar amount uses two decimals and thousands separators (en_US_POSIX).
    public static func summary(of holdings: [WalletHolding]) -> String {
        let count = holdings.count
        let tokenWord = count == 1 ? "token" : "tokens"
        let total = formatUSD(totalUSD(holdings))
        let unpriced = unpricedCount(holdings)
        var line = "\(count) \(tokenWord) · \(total)"
        if unpriced > 0 {
            line += " · \(unpriced) unpriced"
        }
        return line
    }

    /// USD with a dollar sign, two decimals and thousands separators.
    public static func formatUSD(_ value: Decimal) -> String {
        let formatter = NumberFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.numberStyle = .decimal
        formatter.minimumFractionDigits = 2
        formatter.maximumFractionDigits = 2
        formatter.usesGroupingSeparator = true
        let body = formatter.string(from: NSDecimalNumber(decimal: value)) ?? "0.00"
        return "$" + body
    }

    private static func contains(_ text: String, _ needle: String) -> Bool {
        text.range(of: needle, options: [.caseInsensitive, .diacriticInsensitive]) != nil
    }
}
