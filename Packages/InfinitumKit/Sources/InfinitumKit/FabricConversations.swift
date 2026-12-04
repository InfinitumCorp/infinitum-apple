import Foundation

/// One chat in the FabriC++ conversation list. Message content is never held here, only the preview line.
public struct FabricConversation: Identifiable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let preview: String
    public let lastActivity: Date
    public let unreadCount: Int
    public let isPinned: Bool

    public init(
        id: String,
        title: String,
        preview: String = "",
        lastActivity: Date,
        unreadCount: Int = 0,
        isPinned: Bool = false
    ) {
        self.id = id
        self.title = title
        self.preview = preview
        self.lastActivity = lastActivity
        self.unreadCount = max(unreadCount, 0)
        self.isPinned = isPinned
    }
}

/// Pure, UI-free model for the FabriC++ conversation list: ordering, unread filter, search and a summary line.
public enum FabricConversations {
    /// Pinned chats first, then the most recent activity, then title (locale-aware), then id so the order is stable.
    public static func ordered(_ items: [FabricConversation]) -> [FabricConversation] {
        items.sorted { lhs, rhs in
            if lhs.isPinned != rhs.isPinned { return lhs.isPinned }
            if lhs.lastActivity != rhs.lastActivity { return lhs.lastActivity > rhs.lastActivity }
            let byTitle = lhs.title.localizedStandardCompare(rhs.title)
            if byTitle != .orderedSame { return byTitle == .orderedAscending }
            return lhs.id < rhs.id
        }
    }

    /// Ordered chats, optionally only those with unread messages and/or matching a search.
    /// The search looks at the title and the preview, case- and diacritic-insensitive. A whitespace-only query matches everything.
    public static func visible(
        _ items: [FabricConversation],
        unreadOnly: Bool = false,
        matching query: String = ""
    ) -> [FabricConversation] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return ordered(items).filter { chat in
            if unreadOnly, chat.unreadCount == 0 { return false }
            guard !needle.isEmpty else { return true }
            return chat.title.range(of: needle, options: [.caseInsensitive, .diacriticInsensitive]) != nil
                || chat.preview.range(of: needle, options: [.caseInsensitive, .diacriticInsensitive]) != nil
        }
    }

    /// Total unread messages across all chats.
    public static func totalUnread(_ items: [FabricConversation]) -> Int {
        items.reduce(0) { $0 + $1.unreadCount }
    }

    /// One header line, for example "3 chats · 5 unread" or "1 chat · no unread".
    public static func summary(of items: [FabricConversation]) -> String {
        let chatWord = items.count == 1 ? "chat" : "chats"
        let unread = totalUnread(items)
        let unreadPart = unread == 0 ? "no unread" : "\(unread) unread"
        return "\(items.count) \(chatWord) · \(unreadPart)"
    }
}
