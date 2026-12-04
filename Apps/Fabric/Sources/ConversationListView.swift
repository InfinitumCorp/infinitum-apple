import SwiftUI
import InfinitumKit

/// FabriC++ conversation list: a summary line, an unread filter and a searchable list of chats.
/// New screen. It is not linked from existing navigation yet (that needs William's OK, because it would add a visible entry point).
/// Infinitum branding for new screens: white background, black lettering, light mode only.
struct ConversationListView: View {
    let chats: [FabricConversation]
    @State private var unreadOnly = false
    @State private var query = ""

    init(chats: [FabricConversation] = ConversationListView.sampleChats) {
        self.chats = chats
    }

    private var visible: [FabricConversation] {
        FabricConversations.visible(chats, unreadOnly: unreadOnly, matching: query)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(FabricConversations.summary(of: chats))
                .font(Theme.font(15))
                .foregroundStyle(Theme.muted)
                .padding(.horizontal, 16)
                .padding(.top, 12)

            HStack(spacing: 8) {
                chip(title: "All", selected: !unreadOnly) { unreadOnly = false }
                chip(title: "Unread", selected: unreadOnly) { unreadOnly = true }
            }
            .padding(16)

            if visible.isEmpty {
                Text(chats.isEmpty ? "No chats yet." : "No chats match.")
                    .font(Theme.font(16))
                    .foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                List(visible) { chat in
                    HStack(alignment: .top, spacing: 12) {
                        VStack(alignment: .leading, spacing: 4) {
                            HStack {
                                if chat.isPinned {
                                    Text("PINNED")
                                        .font(Theme.font(11, weight: .medium))
                                        .foregroundStyle(Theme.ink)
                                }
                                Text(chat.title)
                                    .font(Theme.font(17, weight: .medium))
                                    .foregroundStyle(Theme.ink)
                                    .lineLimit(1)
                            }
                            Text(chat.preview.isEmpty ? "No messages" : chat.preview)
                                .font(Theme.font(14))
                                .foregroundStyle(Theme.muted)
                                .lineLimit(1)
                        }
                        Spacer(minLength: 8)
                        if chat.unreadCount > 0 {
                            Text("\(chat.unreadCount)")
                                .font(Theme.font(12, weight: .medium))
                                .foregroundStyle(Theme.paper)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 2)
                                .background(Theme.ink)
                        }
                    }
                    .padding(.vertical, 4)
                    .listRowBackground(Theme.paper)
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
            }
        }
        .background(Theme.paper.ignoresSafeArea())
        .navigationTitle("Chats")
        .searchable(text: $query, prompt: "Search chats")
        .preferredColorScheme(.light)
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

    /// Stub data for previews and until the live FabriC++ conversation feed is wired in.
    static let sampleChats: [FabricConversation] = [
        FabricConversation(id: "team", title: "Team", preview: "Build is green on the Mac", lastActivity: .now, unreadCount: 2, isPinned: true),
        FabricConversation(id: "family", title: "Family", preview: "See you at 6", lastActivity: .now.addingTimeInterval(-3600), unreadCount: 1),
        FabricConversation(id: "notes", title: "Notes to self", preview: "", lastActivity: .now.addingTimeInterval(-86_400)),
    ]
}

#Preview {
    NavigationStack {
        ConversationListView()
    }
}
