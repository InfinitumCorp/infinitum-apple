import Foundation

/// What kind of entry a Cumulus://Cloud item is, used for its row label and for filtering.
public enum CloudItemKind: String, CaseIterable, Identifiable, Sendable {
    case folder
    case document
    case image
    case other

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .folder: return "Folder"
        case .document: return "Document"
        case .image: return "Image"
        case .other: return "File"
        }
    }
}

/// One entry in Cumulus://Cloud. Folders carry no size.
public struct CloudItem: Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let kind: CloudItemKind
    public let sizeBytes: Int64?
    public let modified: Date

    public init(id: String, name: String, kind: CloudItemKind, sizeBytes: Int64? = nil, modified: Date) {
        self.id = id
        self.name = name
        self.kind = kind
        self.sizeBytes = kind == .folder ? nil : sizeBytes
        self.modified = modified
    }
}

/// Pure, UI-free model for the Cumulus://Cloud file list: kind detection, ordering, search and a summary line.
public enum CloudFiles {
    static let imageExtensions: Set<String> = ["jpg", "jpeg", "png", "gif", "heic", "heif", "webp"]
    static let documentExtensions: Set<String> = ["pdf", "txt", "md", "rtf", "doc", "docx", "pages", "xls", "xlsx", "csv", "numbers", "ppt", "pptx", "key"]

    /// Kind from a file name's extension. A name with no extension is treated as a folder when `isFolder` is true, otherwise as other.
    public static func kind(forName name: String, isFolder: Bool = false) -> CloudItemKind {
        if isFolder { return .folder }
        let ext = (name as NSString).pathExtension.lowercased()
        if imageExtensions.contains(ext) { return .image }
        if documentExtensions.contains(ext) { return .document }
        return .other
    }

    /// Folders first, then by name (case- and locale-aware), then by id so the order is stable.
    public static func ordered(_ items: [CloudItem]) -> [CloudItem] {
        items.sorted { lhs, rhs in
            let lhsFolder = lhs.kind == .folder
            let rhsFolder = rhs.kind == .folder
            if lhsFolder != rhsFolder { return lhsFolder }
            let byName = lhs.name.localizedStandardCompare(rhs.name)
            if byName != .orderedSame { return byName == .orderedAscending }
            return lhs.id < rhs.id
        }
    }

    /// Ordered items, optionally narrowed to one kind and to a name search.
    /// The search is case- and diacritic-insensitive. A whitespace-only query matches everything.
    public static func visible(
        _ items: [CloudItem],
        kind: CloudItemKind? = nil,
        matching query: String = ""
    ) -> [CloudItem] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return ordered(items).filter { item in
            if let kind, item.kind != kind { return false }
            guard !needle.isEmpty else { return true }
            return item.name.range(of: needle, options: [.caseInsensitive, .diacriticInsensitive]) != nil
        }
    }

    /// Total of all file sizes (folders are not counted).
    public static func totalBytes(of items: [CloudItem]) -> Int64 {
        items.reduce(into: Int64(0)) { total, item in
            total += item.sizeBytes ?? 0
        }
    }

    /// Plain-language size, deterministic across locales: "512 B", "1.5 KB", "2.0 MB", "3.2 GB".
    public static func formattedSize(_ bytes: Int64) -> String {
        let value = max(bytes, 0)
        if value < 1024 { return "\(value) B" }
        let units = ["KB", "MB", "GB", "TB"]
        var size = Double(value)
        var index = -1
        while size >= 1024, index < units.count - 1 {
            size /= 1024
            index += 1
        }
        return String(format: "%.1f %@", size, units[index])
    }

    /// One line for a header, for example "2 folders · 3 files · 4.5 MB".
    public static func summary(of items: [CloudItem]) -> String {
        let folders = items.filter { $0.kind == .folder }.count
        let files = items.count - folders
        let folderWord = folders == 1 ? "folder" : "folders"
        let fileWord = files == 1 ? "file" : "files"
        return "\(folders) \(folderWord) · \(files) \(fileWord) · \(formattedSize(totalBytes(of: items)))"
    }
}
