import Foundation

/// One message in the Cumulus://Mail inbox list.
public struct MailMessage: Identifiable, Equatable, Sendable {
    public let id: String
    public let sender: String
    public let subject: String
    public let body: String
    public let receivedAt: Date
    public let isUnread: Bool
    public let isStarred: Bool

    public init(
        id: String,
        sender: String,
        subject: String,
        body: String = "",
        receivedAt: Date,
        isUnread: Bool = false,
        isStarred: Bool = false
    ) {
        self.id = id
        self.sender = sender
        self.subject = subject
        self.body = body
        self.receivedAt = receivedAt
        self.isUnread = isUnread
        self.isStarred = isStarred
    }
}

/// Which slice of the inbox is shown.
public enum MailFilter: String, CaseIterable, Identifiable, Sendable {
    case all
    case unread
    case starred

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .all: return "All"
        case .unread: return "Unread"
        case .starred: return "Starred"
        }
    }
}

/// Pure, UI-free model for the Cumulus://Mail inbox list: ordering, filtering, search, previews and a summary line.
public enum CumulusMail {
    /// Newest first, then by id so the order is stable when two messages share a timestamp.
    public static func ordered(_ messages: [MailMessage]) -> [MailMessage] {
        messages.sorted { lhs, rhs in
            if lhs.receivedAt != rhs.receivedAt { return lhs.receivedAt > rhs.receivedAt }
            return lhs.id < rhs.id
        }
    }

    /// Ordered messages, narrowed to one filter and to a search over sender and subject.
    /// The search is case- and diacritic-insensitive. A whitespace-only query matches everything.
    public static func visible(
        _ messages: [MailMessage],
        filter: MailFilter = .all,
        matching query: String = ""
    ) -> [MailMessage] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return ordered(messages).filter { message in
            switch filter {
            case .all: break
            case .unread: if !message.isUnread { return false }
            case .starred: if !message.isStarred { return false }
            }
            guard !needle.isEmpty else { return true }
            return contains(message.sender, needle) || contains(message.subject, needle)
        }
    }

    /// Number of unread messages in the inbox.
    public static func unreadCount(_ messages: [MailMessage]) -> Int {
        messages.filter(\.isUnread).count
    }

    /// Single-line preview for a list row: whitespace collapsed, cut at a word boundary, with "…" when shortened.
    /// A limit of zero or less returns an empty string.
    public static func preview(of body: String, limit: Int = 90) -> String {
        guard limit > 0 else { return "" }
        let collapsed = body
            .split(whereSeparator: { $0.isWhitespace || $0.isNewline })
            .joined(separator: " ")
        guard collapsed.count > limit else { return collapsed }
        let hardCut = collapsed.prefix(limit)
        if let lastSpace = hardCut.lastIndex(of: " "), lastSpace > hardCut.startIndex {
            return String(hardCut[..<lastSpace]) + "…"
        }
        return String(hardCut) + "…"
    }

    /// One line for a header, for example "12 messages · 3 unread".
    public static func summary(of messages: [MailMessage]) -> String {
        let total = messages.count
        let unread = unreadCount(messages)
        let messageWord = total == 1 ? "message" : "messages"
        return "\(total) \(messageWord) · \(unread) unread"
    }

    private static func contains(_ text: String, _ needle: String) -> Bool {
        text.range(of: needle, options: [.caseInsensitive, .diacriticInsensitive]) != nil
    }
}
