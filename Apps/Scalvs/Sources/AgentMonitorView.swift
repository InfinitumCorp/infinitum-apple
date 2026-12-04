import SwiftUI
import InfinitumKit

/// SCALVS.ai agent monitor: a status header, a state filter and a searchable list of agents.
/// New screen. It is not linked from existing navigation yet (that needs William's OK, because it would add a visible entry point).
/// Infinitum branding for new screens: white background, black lettering, light mode only.
struct AgentMonitorView: View {
    let agents: [ScalvsAgent]
    @State private var filter: ScalvsAgentStatus?
    @State private var query = ""

    init(agents: [ScalvsAgent] = AgentMonitorView.sampleAgents) {
        self.agents = agents
    }

    private var visible: [ScalvsAgent] {
        ScalvsAgentFleet.monitor(agents, status: filter, matching: query)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(ScalvsAgentFleet.summary(of: agents))
                .font(Theme.font(15))
                .foregroundStyle(Theme.muted)
                .padding(.horizontal, 16)
                .padding(.top, 12)

            statusFilter
                .padding(16)

            if visible.isEmpty {
                Text(agents.isEmpty ? "No agents yet." : "No agents match.")
                    .font(Theme.font(16))
                    .foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                List(visible) { agent in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(agent.name)
                                .font(Theme.font(17, weight: .medium))
                                .foregroundStyle(Theme.ink)
                            Spacer()
                            Text(agent.status.title.uppercased())
                                .font(Theme.font(12, weight: .medium))
                                .foregroundStyle(Theme.ink)
                        }
                        Text(agent.role)
                            .font(Theme.font(14))
                            .foregroundStyle(Theme.muted)
                        Text("\(agent.completedTasks) tasks completed")
                            .font(Theme.font(12))
                            .foregroundStyle(Theme.muted)
                    }
                    .padding(.vertical, 4)
                    .listRowBackground(Theme.paper)
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
            }
        }
        .background(Theme.paper.ignoresSafeArea())
        .navigationTitle("Agent Monitor")
        .searchable(text: $query, prompt: "Search agents")
        .preferredColorScheme(.light)
    }

    private var statusFilter: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                chip(title: "All", selected: filter == nil) { filter = nil }
                ForEach(ScalvsAgentStatus.allCases) { status in
                    chip(title: status.title, selected: filter == status) { filter = status }
                }
            }
        }
    }

    private func chip(title: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(Theme.font(14, weight: .medium))
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .foregroundStyle(selected ? Theme.paper : Theme.ink)
                .background(selected ? Theme.ink : Theme.paper)
                .overlay(Rectangle().stroke(Theme.ink, lineWidth: 1))
        }
        .buttonStyle(.plain)
    }

    /// Stub data for previews and until the live agent feed is wired in.
    static let sampleAgents: [ScalvsAgent] = [
        ScalvsAgent(id: "research", name: "Researcher", role: "Research and sources", status: .running, completedTasks: 12),
        ScalvsAgent(id: "writer", name: "Writer", role: "Drafts copy", status: .waiting, completedTasks: 4),
        ScalvsAgent(id: "coder", name: "Coder", role: "Writes and tests code", status: .failed, completedTasks: 0),
        ScalvsAgent(id: "seller", name: "Seller", role: "Outreach and sales", status: .paused, completedTasks: 7),
    ]
}

#Preview {
    NavigationStack {
        AgentMonitorView()
    }
}
