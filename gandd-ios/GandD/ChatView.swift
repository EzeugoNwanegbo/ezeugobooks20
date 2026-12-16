import SwiftUI

struct ChatMessage: Identifiable, Equatable {
    let id = UUID()
    let role: String
    var text: String
    var mode: String?
    var sources: [WebSource] = []
    var streaming = false
}

@MainActor
@Observable
final class ChatModel {
    var messages: [ChatMessage] = []
    var mode: ChatMode = .detailed
    var sending = false
    var attached: [LibraryDocument] = []
    var notesUsedToday = 0
    var conversationId: String?
    private var task: Task<Void, Never>?

    static let notesDailyLimit = 2
    var notesLeft: Int { max(0, Self.notesDailyLimit - notesUsedToday) }

    func newChat() {
        stop()
        messages = []
        conversationId = nil
        attached = []
    }

    func stop() {
        task?.cancel()
        task = nil
        sending = false
        if let i = messages.lastIndex(where: { $0.streaming }) { messages[i].streaming = false }
    }

    func open(_ c: Conversation) async {
        stop()
        conversationId = c.id
        messages = ((try? await ChatService.messages(conversationId: c.id)) ?? []).map {
            ChatMessage(role: $0.role, text: $0.content, mode: $0.mode, sources: $0.sourceRefs ?? [])
        }
    }

    /// Rewrites a sent question: everything from that question on is replaced
    /// by the edited question and a fresh answer (same as the website's edit).
    func edit(at index: Int, to text: String, app: AppState) {
        guard messages.indices.contains(index), messages[index].role == "user" else { return }
        stop()
        messages = Array(messages[..<index])
        send(text, app: app)
    }

    func send(_ text: String, app: AppState) {
        guard !sending, let uid = app.userId else { return }
        var effective = mode
        var notice: String?
        if mode == .detailedPlus && notesLeft == 0 {
            effective = .detailed
            notice = "You've used today's \(Self.notesDailyLimit) sets of notes, so this answer is in Detailed mode. It resets at midnight."
        }
        let history = messages.filter { !$0.text.isEmpty }.map { ["role": $0.role, "content": $0.text] }
            + [["role": "user", "content": text]]
        let recent = messages.suffix(6).map(\.text).joined(separator: " ")
        messages.append(ChatMessage(role: "user", text: text))
        messages.append(ChatMessage(role: "assistant", text: notice.map { "_\($0)_\n\n" } ?? "", mode: effective.rawValue, streaming: true))
        let idx = messages.count - 1
        sending = true
        let selected = attached.map(\.id)
        let profile = app.profile

        task = Task {
            // Save the question (creating the conversation on the first message).
            let cid: String? = await {
                if let id = conversationId { return id }
                let title = String(text.split(separator: "\n").first?.prefix(60) ?? "New conversation")
                let id = try? await ChatService.createConversation(userId: uid, title: title)
                conversationId = id
                return id
            }()
            if let cid { await ChatService.saveMessage(userId: uid, conversationId: cid, role: "user", content: text, mode: effective.rawValue, sources: []) }

            var docs: [ChatService.DocumentExcerpt] = []
            if !selected.isEmpty || !ChatService.looksCasual(text) {
                docs = await ChatService.retrieve(query: text, selected: selected, recent: recent)
            }
            let docMode = !selected.isEmpty ? "selected" : (docs.isEmpty ? "none" : "smart")

            var answer = ""
            do {
                for try await event in ChatService.stream(history: history, profile: profile, mode: effective,
                                                          documents: docs, documentMode: docMode) {
                    if Task.isCancelled { break }
                    switch event {
                    case .delta(let chunk):
                        answer += chunk
                        messages[idx].text += chunk
                    case .sources(let s):
                        for src in s where !messages[idx].sources.contains(where: { $0.url == src.url }) {
                            messages[idx].sources.append(src)
                        }
                    }
                }
                if answer.isEmpty && !Task.isCancelled {
                    messages[idx].text += "The answer stopped before anything arrived. Please try again."
                }
            } catch {
                if !Task.isCancelled {
                    messages[idx].text += messages[idx].text.isEmpty ? "⚠️ \(error.localizedDescription)" : "\n\n⚠️ \(error.localizedDescription)"
                }
            }
            messages[idx].streaming = false
            sending = false

            if let cid, !answer.isEmpty {
                await ChatService.saveMessage(userId: uid, conversationId: cid, role: "assistant", content: answer,
                                              mode: effective.rawValue, sources: Array(messages[idx].sources.prefix(6)))
                await ChatService.touch(cid)
                if effective == .detailedPlus { notesUsedToday += 1 }
            }
        }
    }
}

struct ChatView: View {
    @Environment(AppState.self) private var app
    @State private var model = ChatModel()
    @State private var draft = ""
    @State private var showAttach = false
    @State private var toast: String?
    @State private var editingIndex: Int?
    @FocusState private var inputFocused: Bool

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
                ScrollView {
                    if model.messages.isEmpty {
                        EmptyChat(name: app.profile.name).padding(.top, 80)
                    }
                    LazyVStack(alignment: .leading, spacing: 18) {
                        ForEach(Array(model.messages.enumerated()), id: \.element.id) { i, m in
                            MessageRow(message: m, canEdit: !model.sending) { beginEdit(i) }
                                .id(m.id)
                        }
                    }
                    .padding(.horizontal)
                    .padding(.bottom, 12)
                }
                .scrollDismissesKeyboard(.interactively)
                .onChange(of: model.messages.last?.text) {
                    if let id = model.messages.last?.id { proxy.scrollTo(id, anchor: .bottom) }
                }
            }
            .background(Theme.black)
            .safeAreaInset(edge: .bottom) { composer }
            .navigationTitle(model.messages.isEmpty ? "Ask G&D" : "Chat")
            .navigationBarTitleDisplayMode(model.messages.isEmpty ? .large : .inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { withAnimation(.snappy) { app.menuOpen = true } } label: {
                        Image(systemName: "line.3.horizontal")
                    }
                    .accessibilityLabel("Menu and chat history")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        let wasEmpty = model.messages.isEmpty && draft.isEmpty
                        model.newChat()
                        editingIndex = nil
                        draft = ""
                        inputFocused = true
                        flash(wasEmpty ? "You're already in a new chat. Type your question below." : "New chat started")
                    } label: { Image(systemName: "square.and.pencil") }
                        .accessibilityLabel("New chat")
                }
            }
            .overlay(alignment: .top) {
                if let toast {
                    Text(toast).font(.footnote.weight(.medium)).padding(.horizontal, 14).padding(.vertical, 10)
                        .background(.regularMaterial, in: Capsule()).padding(.top, 8)
                        .transition(.move(edge: .top).combined(with: .opacity))
                }
            }
            .onChange(of: app.conversationToOpen) {
                guard let c = app.conversationToOpen else { return }
                app.conversationToOpen = nil
                editingIndex = nil
                draft = ""
                Task { await model.open(c) }
            }
            .onChange(of: app.newChatRequests) {
                model.newChat()
                editingIndex = nil
                draft = ""
                inputFocused = true
            }
            .sheet(isPresented: $showAttach) {
                AttachSheet(selected: $model.attached)
            }
            .task {
                if let uid = app.userId { model.notesUsedToday = await ChatService.notesUsedToday(userId: uid) }
                if let pref = app.profile.text("preferred_mode"), let m = ChatMode(rawValue: pref) { model.mode = m }
            }
        }
    }

    private var composer: some View {
        VStack(spacing: 8) {
            if editingIndex != nil {
                HStack {
                    Label("Editing your message", systemImage: "pencil").font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.copper)
                    Spacer()
                    Button("Cancel") {
                        editingIndex = nil
                        draft = ""
                    }
                    .font(.footnote)
                }
                .padding(.horizontal)
            }
            if !model.attached.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        ForEach(model.attached) { d in
                            Label(d.fileName, systemImage: "doc.fill").lineLimit(1).font(.caption)
                                .padding(.horizontal, 10).padding(.vertical, 6)
                                .background(Theme.elevated, in: Capsule())
                        }
                    }
                    .padding(.horizontal)
                }
            }
            HStack(alignment: .bottom, spacing: 10) {
                Menu {
                    Section("Answer style") {
                        ForEach(ChatMode.allCases) { m in
                            Button {
                                model.mode = m
                            } label: {
                                Label(m == .detailedPlus ? "Full notes (\(model.notesLeft) left today)" : m.rawValue,
                                      systemImage: model.mode == m ? "checkmark" : m.symbol)
                            }
                        }
                    }
                    Button { showAttach = true } label: { Label("Attach from Library", systemImage: "paperclip") }
                } label: {
                    Image(systemName: "plus").font(.title3.weight(.medium))
                        .frame(width: 40, height: 40).background(Theme.elevated, in: Circle())
                }
                .accessibilityLabel("Answer style and attachments")

                TextField("Ask about your study material", text: $draft, axis: .vertical)
                    .lineLimit(1...6)
                    .focused($inputFocused)
                    .padding(.horizontal, 14).padding(.vertical, 10)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))

                Button {
                    if model.sending { model.stop() } else { submit() }
                } label: {
                    Image(systemName: model.sending ? "stop.fill" : "arrow.up")
                        .font(.headline).foregroundStyle(Theme.onCopper)
                        .frame(width: 40, height: 40).background(Theme.copper, in: Circle())
                }
                .opacity(!model.sending && draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? 0.45 : 1)
                .accessibilityLabel(model.sending ? "Stop" : "Send")
            }
            .padding(.horizontal)
            Text("\(model.mode.label) mode").font(.caption2).foregroundStyle(.secondary)
        }
        .padding(.top, 8).padding(.bottom, 6)
        .background(.bar)
    }

    private func submit() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else {
            inputFocused = true
            flash("Type a question first.")
            return
        }
        draft = ""
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        if let i = editingIndex {
            editingIndex = nil
            model.edit(at: i, to: text, app: app)
        } else {
            model.send(text, app: app)
        }
    }

    private func beginEdit(_ index: Int) {
        guard !model.sending, model.messages.indices.contains(index) else { return }
        editingIndex = index
        draft = model.messages[index].text
        inputFocused = true
        UISelectionFeedbackGenerator().selectionChanged()
    }

    private func flash(_ text: String) {
        withAnimation { toast = text }
        Task {
            try? await Task.sleep(for: .seconds(2.2))
            withAnimation { if toast == text { toast = nil } }
        }
    }
}

private struct EmptyChat: View {
    let name: String?
    var body: some View {
        VStack(spacing: 12) {
            Image(systemName: "book.closed.fill").font(.system(size: 38)).foregroundStyle(Theme.copper)
            Text(name.map { "Hi \($0.split(separator: " ").first ?? ""), what are we studying?" } ?? "What are we studying?")
                .font(.title3.weight(.semibold)).multilineTextAlignment(.center)
            Text("Answers come from your Library, with page references.")
                .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }
        .padding(.horizontal, 32)
        .frame(maxWidth: .infinity)
    }
}

private struct MessageRow: View {
    let message: ChatMessage
    var canEdit = false
    var onEdit: () -> Void = {}

    var body: some View {
        if message.role == "user" {
            VStack(alignment: .trailing, spacing: 4) {
                HStack {
                    Spacer(minLength: 48)
                    Text(message.text)
                        .padding(.horizontal, 14).padding(.vertical, 10)
                        .background(Theme.elevated, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                        .contextMenu {
                            if canEdit {
                                Button { onEdit() } label: { Label("Edit", systemImage: "pencil") }
                            }
                            Button { UIPasteboard.general.string = message.text } label: {
                                Label("Copy", systemImage: "doc.on.doc")
                            }
                        }
                }
                if canEdit {
                    Button(action: onEdit) {
                        Label("Edit", systemImage: "pencil").labelStyle(.iconOnly)
                            .font(.footnote).foregroundStyle(.secondary)
                            .frame(width: 32, height: 28)
                    }
                    .accessibilityLabel("Edit message")
                }
            }
        } else {
            VStack(alignment: .leading, spacing: 10) {
                if message.text.isEmpty && message.streaming {
                    HStack(spacing: 8) { ProgressView(); Text("Reading your material…").foregroundStyle(.secondary) }
                        .font(.subheadline)
                } else {
                    MarkdownText(message.text)
                }
                if !message.sources.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Sources").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                        ForEach(message.sources, id: \.url) { s in
                            if let url = URL(string: s.url) {
                                Link(destination: url) {
                                    Label(s.title, systemImage: "link").font(.caption).lineLimit(1)
                                }
                            }
                        }
                    }
                }
                if !message.streaming && !message.text.isEmpty {
                    HStack(spacing: 18) {
                        Button { UIPasteboard.general.string = message.text } label: { Image(systemName: "doc.on.doc") }
                            .accessibilityLabel("Copy answer")
                        ShareLink(item: message.text) { Image(systemName: "square.and.arrow.up") }
                    }
                    .font(.footnote).foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

private struct HistorySheet: View {
    @Environment(AppState.self) private var app
    @Environment(\.dismiss) private var dismiss
    let onOpen: (Conversation) -> Void
    @State private var items: [Conversation] = []
    @State private var loading = true

    var body: some View {
        NavigationStack {
            List {
                if !loading && items.isEmpty {
                    ContentUnavailableView("No chats yet", systemImage: "bubble.left.and.bubble.right",
                                           description: Text("Your conversations appear here, on every device."))
                }
                ForEach(items) { c in
                    Button {
                        onOpen(c)
                        dismiss()
                    } label: {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(c.title).foregroundStyle(Theme.bone).lineLimit(2)
                            if let d = c.updatedDate {
                                Text(d, style: .relative).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                .onDelete { idx in
                    let ids = idx.map { items[$0].id }
                    items.remove(atOffsets: idx)
                    Task { for id in ids { try? await ChatService.deleteConversation(id) } }
                }
            }
            .overlay { if loading { ProgressView() } }
            .navigationTitle("History")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .task {
                if let uid = app.userId { items = (try? await ChatService.conversations(userId: uid)) ?? [] }
                loading = false
            }
        }
    }
}

private struct AttachSheet: View {
    @Binding var selected: [LibraryDocument]
    @Environment(\.dismiss) private var dismiss
    @State private var docs: [LibraryDocument] = []
    @State private var loading = true

    var body: some View {
        NavigationStack {
            List {
                if !loading && docs.isEmpty {
                    ContentUnavailableView("No ready documents", systemImage: "doc",
                                           description: Text("Upload PDFs in the Library tab first."))
                }
                ForEach(docs) { d in
                    let isOn = selected.contains(d)
                    Button {
                        if isOn { selected.removeAll { $0 == d } } else { selected.append(d) }
                    } label: {
                        HStack {
                            Label(d.fileName, systemImage: "doc.text").foregroundStyle(Theme.bone).lineLimit(2)
                            Spacer()
                            Image(systemName: isOn ? "checkmark.circle.fill" : "circle")
                                .foregroundStyle(isOn ? Theme.copper : .secondary)
                        }
                    }
                }
            }
            .overlay { if loading { ProgressView() } }
            .navigationTitle("Attach documents")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Clear") { selected = [] } }
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .task {
                docs = ((try? await LibraryService.list()) ?? []).filter(\.isReady)
                loading = false
            }
        }
        .presentationDetents([.medium, .large])
    }
}
