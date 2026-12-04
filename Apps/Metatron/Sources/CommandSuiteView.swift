import SwiftUI
import InfinitumKit

/// METATRON command suite: Home, Business and Personal lenses with search.
/// New screen. It is not linked from existing navigation yet (that needs William's OK, because it would add a visible entry point).
/// Infinitum branding for new screens: white background, black lettering, light mode only.
struct CommandSuiteView: View {
    @State private var mode: CommandSuiteMode = .home
    @State private var query = ""

    private var commands: [CommandSuiteItem] {
        MetatronCommandSuite.commands(for: mode, matching: query)
    }

    var body: some View {
        VStack(spacing: 0) {
            Picker("Lens", selection: $mode) {
                ForEach(CommandSuiteMode.allCases) { lens in
                    Text(lens.title).tag(lens)
                }
            }
            .pickerStyle(.segmented)
            .padding(16)

            if commands.isEmpty {
                Text("No commands match \u{201C}\(query)\u{201D}.")
                    .font(Theme.font(16))
                    .foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                List(commands) { item in
                    Label {
                        Text(item.title)
                            .font(Theme.font(17))
                            .foregroundStyle(Theme.ink)
                    } icon: {
                        Image(systemName: item.symbol)
                            .foregroundStyle(Theme.ink)
                    }
                    .listRowBackground(Theme.paper)
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
            }
        }
        .background(Theme.paper.ignoresSafeArea())
        .navigationTitle("Command Suite")
        .searchable(text: $query, prompt: "Search commands")
        .preferredColorScheme(.light)
    }
}

#Preview {
    NavigationStack {
        CommandSuiteView()
    }
}
