import Foundation

/// Where one execution task sits in the ARCHITECT workspace.
public enum ArchitectTaskState: String, CaseIterable, Identifiable, Sendable {
    case running
    case blocked
    case queued
    case done

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .running: return "Running"
        case .blocked: return "Blocked"
        case .queued: return "Queued"
        case .done: return "Done"
        }
    }

    /// Lower ranks are shown first: active work, then what is stuck, then what is waiting, then finished work.
    var rank: Int {
        switch self {
        case .running: return 0
        case .blocked: return 1
        case .queued: return 2
        case .done: return 3
        }
    }
}

/// One execution task in the ARCHITECT workspace. Higher `priority` is more urgent.
public struct ArchitectTask: Identifiable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let detail: String
    public let state: ArchitectTaskState
    public let priority: Int

    public init(id: String, title: String, detail: String, state: ArchitectTaskState, priority: Int = 0) {
        self.id = id
        self.title = title
        self.detail = detail
        self.state = state
        self.priority = priority
    }
}

/// Pure, UI-free task model for the ARCHITECT execution workspace.
/// Ordering is by state rank, then priority (highest first), then the order the tasks were supplied in.
public enum ArchitectWorkspace {
    /// How many tasks are in each state. Every state is present, even when its count is zero.
    public static func counts(of tasks: [ArchitectTask]) -> [ArchitectTaskState: Int] {
        var result = Dictionary(uniqueKeysWithValues: ArchitectTaskState.allCases.map { ($0, 0) })
        for task in tasks {
            result[task.state, default: 0] += 1
        }
        return result
    }

    /// One line for a header, for example "Running 1 · Blocked 0 · Queued 3 · Done 4".
    public static func summary(of tasks: [ArchitectTask]) -> String {
        let counts = counts(of: tasks)
        return ArchitectTaskState.allCases
            .map { "\($0.title) \(counts[$0] ?? 0)" }
            .joined(separator: " · ")
    }

    /// Every task in display order.
    public static func ordered(_ tasks: [ArchitectTask]) -> [ArchitectTask] {
        tasks.enumerated()
            .sorted { lhs, rhs in
                if lhs.element.state.rank != rhs.element.state.rank {
                    return lhs.element.state.rank < rhs.element.state.rank
                }
                if lhs.element.priority != rhs.element.priority {
                    return lhs.element.priority > rhs.element.priority
                }
                return lhs.offset < rhs.offset
            }
            .map(\.element)
    }

    /// Tasks in display order, optionally narrowed to one state and to a search query.
    /// The query is case- and diacritic-insensitive and matches the title or detail. Whitespace-only queries match everything.
    public static func tasks(
        _ tasks: [ArchitectTask],
        state: ArchitectTaskState? = nil,
        matching query: String = ""
    ) -> [ArchitectTask] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return ordered(tasks).filter { task in
            if let state, task.state != state { return false }
            guard !needle.isEmpty else { return true }
            return task.title.range(of: needle, options: [.caseInsensitive, .diacriticInsensitive]) != nil
                || task.detail.range(of: needle, options: [.caseInsensitive, .diacriticInsensitive]) != nil
        }
    }
}
