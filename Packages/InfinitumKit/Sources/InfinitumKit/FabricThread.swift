import Foundation

/// Delivery state of one outgoing FabriC++ message.
public enum FabricMessageState: String, Equatable, Sendable, CaseIterable {
    case sending
    case sent
    case delivered
    case read
    case failed
}

/// One message in a FabriC++ thread. Message bodies are never held here, only ids, sender, time and state.
public struct FabricMessage: Identifiable, Equatable, Sendable {
    public let id: String
    public let senderId: String
    public let sentAt: Date
    public let isOutgoing: Bool
    public let state: FabricMessageState

    public init(
        id: String,
        senderId: String,
        sentAt: Date,
        isOutgoing: Bool,
        state: FabricMessageState = .sent
    ) {
        self.id = id
        self.senderId = senderId
        self.sentAt = sentAt
        self.isOutgoing = isOutgoing
        self.state = state
    }
}

/// A block of consecutive messages from one sender, shown as a single group in the thread.
public struct FabricMessageRun: Equatable, Sendable {
    public let messages: [FabricMessage]
    /// True for the first run of a calendar day, so the view can draw a day separator above it.
    public let startsNewDay: Bool

    public var senderId: String { messages[0].senderId }
    public var isOutgoing: Bool { messages[0].isOutgoing }
    public var firstId: String { messages[0].id }
}

/// Pure, UI-free model for a FabriC++ thread: ordering, grouping into runs and delivery labels.
public enum FabricThread {
    /// Oldest first. Ties on time fall back to id so the order is stable.
    public static func ordered(_ messages: [FabricMessage]) -> [FabricMessage] {
        messages.sorted { lhs, rhs in
            if lhs.sentAt != rhs.sentAt { return lhs.sentAt < rhs.sentAt }
            return lhs.id < rhs.id
        }
    }

    /// Groups ordered messages into runs. A new run starts when the sender changes, when the gap
    /// from the previous message is longer than `maxGap` seconds, or when the calendar day changes.
    public static func runs(
        _ messages: [FabricMessage],
        calendar: Calendar = .current,
        maxGap: TimeInterval = 300
    ) -> [FabricMessageRun] {
        let sorted = ordered(messages)
        var result: [FabricMessageRun] = []
        var current: [FabricMessage] = []
        var currentStartsDay = false

        func flush() {
            guard !current.isEmpty else { return }
            result.append(FabricMessageRun(messages: current, startsNewDay: currentStartsDay))
            current = []
        }

        for message in sorted {
            guard let last = current.last else {
                current = [message]
                currentStartsDay = isFirstOfDay(message, previous: nil, calendar: calendar)
                continue
            }
            let sameSender = last.senderId == message.senderId && last.isOutgoing == message.isOutgoing
            let closeInTime = message.sentAt.timeIntervalSince(last.sentAt) <= maxGap
            let sameDay = calendar.isDate(last.sentAt, inSameDayAs: message.sentAt)
            if sameSender, closeInTime, sameDay {
                current.append(message)
            } else {
                flush()
                current = [message]
                currentStartsDay = isFirstOfDay(message, previous: last, calendar: calendar)
            }
        }
        flush()
        return result
    }

    /// Delivery state of the newest outgoing message, or nil when nothing has been sent from this device.
    public static func lastOutgoingState(_ messages: [FabricMessage]) -> FabricMessageState? {
        ordered(messages).last(where: { $0.isOutgoing })?.state
    }

    /// Short label for a delivery state, shown under the newest outgoing message.
    public static func statusLabel(for state: FabricMessageState) -> String {
        switch state {
        case .sending: return "Sending"
        case .sent: return "Sent"
        case .delivered: return "Delivered"
        case .read: return "Read"
        case .failed: return "Not delivered"
        }
    }

    /// One header line, for example "4 messages · 1 not delivered" or "0 messages".
    public static func summary(of messages: [FabricMessage]) -> String {
        let count = messages.count
        let noun = count == 1 ? "message" : "messages"
        let failed = messages.filter { $0.state == .failed }.count
        guard failed > 0 else { return "\(count) \(noun)" }
        return "\(count) \(noun) · \(failed) not delivered"
    }

    private static func isFirstOfDay(_ message: FabricMessage, previous: FabricMessage?, calendar: Calendar) -> Bool {
        guard let previous else { return true }
        return !calendar.isDate(previous.sentAt, inSameDayAs: message.sentAt)
    }
}
