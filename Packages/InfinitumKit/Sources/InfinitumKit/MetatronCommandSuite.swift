import Foundation

/// The three lenses of the METATRON command suite: Home, Business and Personal.
public enum CommandSuiteMode: String, CaseIterable, Identifiable, Sendable {
    case home
    case business
    case personal

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .home: return "Home"
        case .business: return "Business"
        case .personal: return "Personal"
        }
    }
}

/// One command shown in the suite. `symbol` is an SF Symbol name, so no bitmap assets are needed.
public struct CommandSuiteItem: Identifiable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let symbol: String
    public let mode: CommandSuiteMode

    public init(id: String, title: String, symbol: String, mode: CommandSuiteMode) {
        self.id = id
        self.title = title
        self.symbol = symbol
        self.mode = mode
    }
}

/// Pure, UI-free catalogue for the METATRON command suite.
/// Filtering is case- and diacritic-insensitive and matches on the title only.
public enum MetatronCommandSuite {
    public static let items: [CommandSuiteItem] = [
        CommandSuiteItem(id: "home.overview", title: "Household overview", symbol: "house", mode: .home),
        CommandSuiteItem(id: "home.bills", title: "Upcoming bills", symbol: "calendar.badge.clock", mode: .home),
        CommandSuiteItem(id: "home.shopping", title: "Shopping list", symbol: "cart", mode: .home),
        CommandSuiteItem(id: "business.pipeline", title: "Sales pipeline", symbol: "chart.bar.xaxis", mode: .business),
        CommandSuiteItem(id: "business.invoices", title: "Invoices and payments", symbol: "doc.text", mode: .business),
        CommandSuiteItem(id: "business.team", title: "Team availability", symbol: "person.3", mode: .business),
        CommandSuiteItem(id: "personal.calendar", title: "Today's schedule", symbol: "sun.max", mode: .personal),
        CommandSuiteItem(id: "personal.goals", title: "Personal goals", symbol: "flag", mode: .personal),
        CommandSuiteItem(id: "personal.notes", title: "Quick notes", symbol: "square.and.pencil", mode: .personal),
    ]

    /// Commands for one mode, in catalogue order, optionally narrowed by a search query.
    /// A query that is empty or only whitespace returns every command for the mode.
    public static func commands(for mode: CommandSuiteMode, matching query: String = "") -> [CommandSuiteItem] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return items.filter { item in
            guard item.mode == mode else { return false }
            guard !needle.isEmpty else { return true }
            return fold(item.title).range(of: fold(needle), options: [.caseInsensitive, .diacriticInsensitive]) != nil
        }
    }

    /// Drops straight and curly apostrophes, so "todays" finds "Today's schedule".
    static func fold(_ text: String) -> String {
        text.replacingOccurrences(of: "'", with: "").replacingOccurrences(of: "\u{2019}", with: "")
    }
}
