import Foundation

/// Run state of one SCALVS.ai agent.
public enum ScalvsAgentStatus: String, CaseIterable, Identifiable, Sendable {
    case running
    case waiting
    case failed
    case paused

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .running: return "Running"
        case .waiting: return "Waiting"
        case .failed: return "Failed"
        case .paused: return "Paused"
        }
    }

    /// Sort rank: failures first so they are never buried, then running, waiting and paused.
    public var rank: Int {
        switch self {
        case .failed: return 0
        case .running: return 1
        case .waiting: return 2
        case .paused: return 3
        }
    }
}

/// One agent in the SCALVS.ai workforce as shown on the monitoring screen.
public struct ScalvsAgent: Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let role: String
    public let status: ScalvsAgentStatus
    /// Tasks finished since the agent was created. Never negative.
    public let completedTasks: Int

    public init(id: String, name: String, role: String, status: ScalvsAgentStatus, completedTasks: Int) {
        self.id = id
        self.name = name
        self.role = role
        self.status = status
        self.completedTasks = max(0, completedTasks)
    }
}

/// Pure, UI-free view of the agent workforce: counts, ordering and search.
/// Used by the monitoring screen; it never talks to the network.
public enum ScalvsAgentFleet {
    /// Number of agents in each state. Every state is present, even at zero, so a UI can always show all four.
    public static func counts(of agents: [ScalvsAgent]) -> [ScalvsAgentStatus: Int] {
        var result = Dictionary(uniqueKeysWithValues: ScalvsAgentStatus.allCases.map { ($0, 0) })
        for agent in agents {
            result[agent.status, default: 0] += 1
        }
        return result
    }

    /// Agents ordered for monitoring: by status rank, then by name (case- and diacritic-insensitive), then by id.
    /// A status filter, when given, keeps only that state. A query matches the name or the role.
    public static func monitor(
        _ agents: [ScalvsAgent],
        status: ScalvsAgentStatus? = nil,
        matching query: String = ""
    ) -> [ScalvsAgent] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return agents
            .filter { agent in
                if let status, agent.status != status { return false }
                guard !needle.isEmpty else { return true }
                return agent.name.range(of: needle, options: [.caseInsensitive, .diacriticInsensitive]) != nil
                    || agent.role.range(of: needle, options: [.caseInsensitive, .diacriticInsensitive]) != nil
            }
            .sorted { lhs, rhs in
                if lhs.status.rank != rhs.status.rank { return lhs.status.rank < rhs.status.rank }
                let byName = lhs.name.compare(rhs.name, options: [.caseInsensitive, .diacriticInsensitive])
                if byName != .orderedSame { return byName == .orderedAscending }
                return lhs.id < rhs.id
            }
    }

    /// One-line summary for a header, for example "3 running · 1 failed".
    /// States with a zero count are left out. An empty fleet gives "No agents".
    public static func summary(of agents: [ScalvsAgent]) -> String {
        guard !agents.isEmpty else { return "No agents" }
        let counts = counts(of: agents)
        let parts = ScalvsAgentStatus.allCases
            .sorted { $0.rank < $1.rank }
            .compactMap { status -> String? in
                let n = counts[status] ?? 0
                return n > 0 ? "\(n) \(status.title.lowercased())" : nil
            }
        return parts.joined(separator: " \u{00B7} ")
    }
}
