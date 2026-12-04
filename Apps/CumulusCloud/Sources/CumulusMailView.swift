import SwiftUI
import InfinitumKit

/// Cumulus://Mail inbox list: a summary line, an All / Unread / Starred filter and a searchable list of messages.
/// New screen. It is not linked from existing navigation yet (that needs William's OK, because it would add a visible entry point).
/// Infinitum branding for new screens: white background, black lettering, light mode only.
struct CumulusMailView: View {
    let messages: [MailMessage]
    @State private var filter: MailFilter = .all
    @State private var query = ""

    init(messages: [MailMessage] = CumulusMailView.sampleMessages) {
        self.messages = messages
    }

    private var visible: [MailMessage] {
        CumulusMail.visible(messages, filter: filter, matching: query)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(CumulusMail.summary(of: messages))
                .font(Theme.font(15))
                .foregroundStyle(Theme.muted)
                .padding(.horizontal, 16)
                .padding(.top, 12)

            filterBar
                .padding(16)

            if visible.isEmpty {
                Text(messages.isEmpty ? "No messages yet." : "No messages match.")
                    .font(Theme.font(16))
                    .foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                List(visible) { message in
                    row(for: message)
                        .listRowBackground(Theme.paper)
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
            }
        }
        .background(Theme.paper.ignoresSafeArea())
        .navigationTitle("Mail")
        .searchable(text: $query, prompt: "Search mail")
        .preferredColorScheme(.light)
    }

    private func row(for message: MailMessage) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                if message.isUnread {
                    Circle()
                        .fill(Theme.ink)
                        .frame(width: 8, height: 8)
                        .accessibilityLabel("Unread")
                }
                Text(message.sender)
                    .font(Theme.font(15, weight: message.isUnread ? .semibold : .regular))
                    .foregroundStyle(Theme.ink)
                    .lineLimit(1)
                Spacer()
                if message.isStarred {
                    Image(systemName: "star.fill")
                        .font(Theme.font(13))
                        .foregroundStyle(Theme.ink)
                        .accessibilityLabel("Starred")
                }
                Text(message.receivedAt.formatted(date: .abbreviated, time: .shortened))
                    .font(Theme.font(12))
                    .foregroundStyle(Theme.muted)
            }
            Text(message.subject)
                .font(Theme.font(16, weight: message.isUnread ? .medium : .regular))
                .foregroundStyle(Theme.ink)
                .lineLimit(1)
            let preview = CumulusMail.preview(of: message.body)
            if !preview.isEmpty {
                Text(preview)
                    .font(Theme.font(14))
                    .foregroundStyle(Theme.muted)
                    .lineLimit(2)
            }
        }
        .padding(.vertical, 4)
    }

    private var filterBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(MailFilter.allCases) { option in
                    chip(title: option.title, selected: filter == option) { filter = option }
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

    /// Stub data for previews and until the live Cumulus Mail feed is wired in.
    static let sampleMessages: [MailMessage] = [
        MailMessage(
            id: "welcome",
            sender: "Cumulus Team",
            subject: "Welcome to Cumulus Mail",
            body: "Your Cumulus ID is your sign-in for every Infinitum app. Start with the inbox, then add a folder.",
            receivedAt: .now,
            isUnread: true,
            isStarred: true
        ),
        MailMessage(
            id: "storage",
            sender: "Cumulus Cloud",
            subject: "Storage summary",
            body: "Your files are backed up and up to date. Review your storage in Settings whenever you like.",
            receivedAt: .now.addingTimeInterval(-3_600),
            isUnread: true
        ),
        MailMessage(
            id: "receipt",
            sender: "Cumulus Billing",
            subject: "Monthly statement",
            body: "Your statement for this month is ready to view. No action is needed.",
            receivedAt: .now.addingTimeInterval(-86_400)
        ),
    ]
}

#Preview {
    NavigationStack {
        CumulusMailView()
    }
}
