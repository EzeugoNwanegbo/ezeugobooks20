import SwiftUI
import UniformTypeIdentifiers

struct LibraryView: View {
    @Environment(AppState.self) private var app
    @State private var docs: [LibraryDocument] = []
    @State private var loading = true
    @State private var uploading = 0
    @State private var search = ""
    @State private var showImporter = false
    @State private var problems: [String] = []

    private var filtered: [LibraryDocument] {
        let q = search.trimmingCharacters(in: .whitespaces).lowercased()
        return q.isEmpty ? docs : docs.filter { $0.fileName.lowercased().contains(q) }
    }

    var body: some View {
        NavigationStack {
            List {
                if uploading > 0 {
                    Section {
                        HStack(spacing: 12) {
                            ProgressView()
                            Text("Uploading and reading \(uploading) file\(uploading == 1 ? "" : "s")…")
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                Section {
                    ForEach(filtered) { doc in DocumentRow(doc: doc) }
                        .onDelete(perform: delete)
                } footer: {
                    if !docs.isEmpty {
                        Text("G&D answers from these files and cites their pages. Swipe left to delete.")
                    }
                }
            }
            .overlay {
                if loading {
                    ProgressView()
                } else if docs.isEmpty && uploading == 0 {
                    ContentUnavailableView {
                        Label("Your Library is empty", systemImage: "books.vertical")
                    } description: {
                        Text("Add lecture notes or textbooks as PDFs. G&D reads them so your answers come from your own material.")
                    } actions: {
                        Button("Add PDFs") { showImporter = true }.buttonStyle(.borderedProminent)
                    }
                }
            }
            .searchable(text: $search, prompt: "Search files")
            .refreshable { await refresh() }
            .navigationTitle("Library")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showImporter = true } label: { Image(systemName: "plus") }
                        .accessibilityLabel("Add PDFs")
                }
            }
            .fileImporter(isPresented: $showImporter, allowedContentTypes: [.pdf], allowsMultipleSelection: true) { result in
                if case .success(let urls) = result { Task { await upload(urls) } }
            }
            .alert("Some files had problems", isPresented: .constant(!problems.isEmpty)) {
                Button("OK") { problems = [] }
            } message: {
                Text(problems.joined(separator: "\n\n"))
            }
            .task { await refresh() }
        }
    }

    private func refresh() async {
        if let list = try? await LibraryService.list() { docs = list }
        loading = false
    }

    private func upload(_ urls: [URL]) async {
        guard let uid = app.userId else { return }
        uploading = urls.count
        var errors: [String] = []
        for url in urls {
            do { try await LibraryService.upload(fileURL: url, userId: uid) }
            catch { errors.append(error.localizedDescription) }
            uploading -= 1
            await refresh()
        }
        UINotificationFeedbackGenerator().notificationOccurred(errors.isEmpty ? .success : .warning)
        problems = errors
    }

    private func delete(_ offsets: IndexSet) {
        let targets = offsets.map { filtered[$0] }
        docs.removeAll { targets.contains($0) }
        Task { for d in targets { try? await LibraryService.delete(d.id) } }
    }
}

private struct DocumentRow: View {
    let doc: LibraryDocument

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "doc.richtext.fill").font(.title2).foregroundStyle(Theme.copper)
            VStack(alignment: .leading, spacing: 3) {
                Text(doc.fileName).foregroundStyle(Theme.bone).lineLimit(2)
                Text([doc.pageCount.map { "\($0) pages" }, doc.sizeLabel.isEmpty ? nil : doc.sizeLabel]
                    .compactMap { $0 }.joined(separator: " · "))
                    .font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            status
        }
        .padding(.vertical, 2)
    }

    @ViewBuilder private var status: some View {
        switch doc.extractStatus {
        case "ready": Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).accessibilityLabel("Ready")
        case "rejected": Text("Too large").font(.caption2.bold()).foregroundStyle(.orange)
        case "error": Text("Failed").font(.caption2.bold()).foregroundStyle(.red)
        default: ProgressView().controlSize(.small)
        }
    }
}
