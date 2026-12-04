import SwiftUI
import InfinitumKit

/// Cumulus://Cloud file list: a summary line, a kind filter and a searchable list of items.
/// New screen. It is not linked from existing navigation yet (that needs William's OK, because it would add a visible entry point).
/// Infinitum branding for new screens: white background, black lettering, light mode only.
struct CloudFilesView: View {
    let items: [CloudItem]
    @State private var filter: CloudItemKind?
    @State private var query = ""

    init(items: [CloudItem] = CloudFilesView.sampleItems) {
        self.items = items
    }

    private var visible: [CloudItem] {
        CloudFiles.visible(items, kind: filter, matching: query)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(CloudFiles.summary(of: items))
                .font(Theme.font(15))
                .foregroundStyle(Theme.muted)
                .padding(.horizontal, 16)
                .padding(.top, 12)

            kindFilter
                .padding(16)

            if visible.isEmpty {
                Text(items.isEmpty ? "No files yet." : "No files match.")
                    .font(Theme.font(16))
                    .foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                List(visible) { item in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(item.name)
                                .font(Theme.font(17, weight: .medium))
                                .foregroundStyle(Theme.ink)
                                .lineLimit(1)
                            Spacer()
                            Text(item.kind.title.uppercased())
                                .font(Theme.font(12, weight: .medium))
                                .foregroundStyle(Theme.ink)
                        }
                        Text(detailLine(for: item))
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
        .navigationTitle("Cloud")
        .searchable(text: $query, prompt: "Search files")
        .preferredColorScheme(.light)
    }

    private func detailLine(for item: CloudItem) -> String {
        guard let size = item.sizeBytes else { return "Folder" }
        return CloudFiles.formattedSize(size)
    }

    private var kindFilter: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                chip(title: "All", selected: filter == nil) { filter = nil }
                ForEach(CloudItemKind.allCases) { kind in
                    chip(title: kind.title, selected: filter == kind) { filter = kind }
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

    /// Stub data for previews and until the live Cumulus Drive listing is wired in.
    static let sampleItems: [CloudItem] = [
        CloudItem(id: "docs", name: "Documents", kind: .folder, modified: .now),
        CloudItem(id: "photos", name: "Photos", kind: .folder, modified: .now),
        CloudItem(id: "plan", name: "Plan.pdf", kind: .document, sizeBytes: 248_000, modified: .now),
        CloudItem(id: "scan", name: "Scan 01.heic", kind: .image, sizeBytes: 3_400_000, modified: .now),
        CloudItem(id: "notes", name: "Notes.txt", kind: .document, sizeBytes: 1_200, modified: .now),
    ]
}

#Preview {
    NavigationStack {
        CloudFilesView()
    }
}
