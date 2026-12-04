import SwiftUI
import InfinitumKit

/// ARCHITECT execution workspace: a status header, a state filter and a searchable task list.
/// New screen. It is not linked from existing navigation yet (that needs William's OK, because it would add a visible entry point).
/// Infinitum branding for new screens: white background, black lettering, light mode only.
struct WorkspaceTasksView: View {
    let tasks: [ArchitectTask]
    @State private var filter: ArchitectTaskState?
    @State private var query = ""

    init(tasks: [ArchitectTask] = WorkspaceTasksView.sampleTasks) {
        self.tasks = tasks
    }

    private var visible: [ArchitectTask] {
        ArchitectWorkspace.tasks(tasks, state: filter, matching: query)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(ArchitectWorkspace.summary(of: tasks))
                .font(Theme.font(15))
                .foregroundStyle(Theme.muted)
                .padding(.horizontal, 16)
                .padding(.top, 12)

            stateFilter
                .padding(16)

            if visible.isEmpty {
                Text(tasks.isEmpty ? "No tasks yet." : "No tasks match.")
                    .font(Theme.font(16))
                    .foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                List(visible) { task in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(task.title)
                                .font(Theme.font(17, weight: .medium))
                                .foregroundStyle(Theme.ink)
                            Spacer()
                            Text(task.state.title.uppercased())
                                .font(Theme.font(12, weight: .medium))
                                .foregroundStyle(Theme.ink)
                        }
                        Text(task.detail)
                            .font(Theme.font(14))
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
        .navigationTitle("Workspace")
        .searchable(text: $query, prompt: "Search tasks")
        .preferredColorScheme(.light)
    }

    private var stateFilter: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                chip(title: "All", selected: filter == nil) { filter = nil }
                ForEach(ArchitectTaskState.allCases) { state in
                    chip(title: state.title, selected: filter == state) { filter = state }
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

    /// Stub data for previews and until the live task feed is wired in.
    static let sampleTasks: [ArchitectTask] = [
        ArchitectTask(id: "build", title: "Build the execution plan", detail: "Split the brief into steps", state: .running, priority: 2),
        ArchitectTask(id: "review", title: "Review the handoff", detail: "Check the notes from the last run", state: .queued, priority: 1),
        ArchitectTask(id: "access", title: "Confirm workspace access", detail: "Waiting on a sign-in", state: .blocked, priority: 3),
        ArchitectTask(id: "setup", title: "Create the workspace", detail: "Done last week", state: .done),
    ]
}

#Preview {
    NavigationStack {
        WorkspaceTasksView()
    }
}
