import Foundation

// Same behaviour as the Android/website clients (gandd-mobile/lib/*.ts):
// retrieval over the user's own chunks, the streaming `chat` function, chat
// history in conversations/messages, and PDF upload + server-side extraction.

enum ChatService {
    struct DocumentExcerpt: Encodable {
        let id: String
        let file_name: String
        let folder: String?
        let excerpt: String
    }

    private struct ChunkRow: Decodable {
        let document_id: String
        let file_name: String
        let folder: String?
        let chunk_index: Int
        let page_start: Int?
        let page_end: Int?
        let content: String
    }

    private static let casual = try! NSRegularExpression(
        pattern: "^(hi|hey|hello|yo|sup|thanks|thank you|thx|ok|okay|cool|nice|great|got it|lol|yes|no|yep|nope|sure)\\b",
        options: [.caseInsensitive])

    static func looksCasual(_ text: String) -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.count <= 3 { return true }
        return t.count < 40 && casual.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)) != nil
    }

    static func terms(_ s: String) -> [String] {
        let cleaned = s.lowercased().map { $0.isLetter || $0.isNumber || $0 == "-" || $0.isWhitespace ? $0 : " " }
        return String(cleaned).split(whereSeparator: \.isWhitespace).map(String.init).filter { $0.count > 2 }.prefix(10).map { $0 }
    }

    /// Hybrid search over the user's document chunks, grouped per document.
    /// Fails soft to [] so chat still answers if retrieval is unavailable.
    static func retrieve(query: String, selected: [String], recent: String) async -> [DocumentExcerpt] {
        do {
            var embedding: String? = nil
            if let (data, resp) = try? await Supabase.shared.invoke("embed", body: ["texts": [query]], timeout: 20),
               (200..<300).contains(resp.statusCode),
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let list = obj["embeddings"] as? [String] {
                embedding = list.first
            }
            let args: [String: Any] = [
                "query_terms": terms("\(query) \(recent)"),
                "query_embedding": embedding as Any? ?? NSNull(),
                "match_document_ids": selected.isEmpty ? NSNull() : selected,
                "match_count": selected.isEmpty ? 24 : 30,
            ]
            let chunks: [ChunkRow] = try await Supabase.shared.rpc("search_document_chunks_hybrid", args)
            var order: [String] = []
            var grouped: [String: DocumentExcerpt] = [:]
            for c in chunks {
                let label: String
                if c.page_start != nil || c.page_end != nil {
                    let end = (c.page_end != nil && c.page_end != c.page_start) ? "-\(c.page_end!)" : ""
                    label = "[Page \(c.page_start.map(String.init) ?? "?")\(end)]"
                } else {
                    label = "[Chunk \(c.chunk_index + 1)]"
                }
                let text = "\(label)\n\(c.content)"
                if let e = grouped[c.document_id] {
                    grouped[c.document_id] = DocumentExcerpt(id: e.id, file_name: e.file_name, folder: e.folder,
                                                             excerpt: String("\(e.excerpt)\n\n\(text)".prefix(24000)))
                } else {
                    order.append(c.document_id)
                    grouped[c.document_id] = DocumentExcerpt(id: c.document_id, file_name: c.file_name, folder: c.folder, excerpt: text)
                }
            }
            return order.compactMap { grouped[$0] }
        } catch {
            return []
        }
    }

    enum Event { case delta(String), sources([WebSource]) }

    /// Streams the answer from the `chat` edge function (Server-Sent Events).
    static func stream(history: [[String: String]], profile: Profile, mode: ChatMode,
                       documents: [DocumentExcerpt], documentMode: String) -> AsyncThrowingStream<Event, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    struct Body: Encodable {
                        let messages: [[String: String]]
                        let profile: Profile
                        let mode: String
                        let documents: [DocumentExcerpt]
                        let documentMode: String
                        let forceWebSearch = false
                    }
                    let body = try JSONEncoder().encode(Body(messages: history, profile: profile, mode: mode.rawValue,
                                                             documents: documents, documentMode: documentMode))
                    let bytes = try await Supabase.shared.stream("chat", body: body)
                    for try await line in bytes.lines {
                        guard line.hasPrefix("data: ") else { continue }
                        let json = line.dropFirst(6).trimmingCharacters(in: .whitespaces)
                        if json == "[DONE]" { break }
                        guard let data = json.data(using: .utf8),
                              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
                        if let src = obj["medai_sources"],
                           let srcData = try? JSONSerialization.data(withJSONObject: src),
                           let sources = try? JSONDecoder().decode([WebSource].self, from: srcData) {
                            continuation.yield(.sources(sources))
                            continue
                        }
                        if let choices = obj["choices"] as? [[String: Any]],
                           let delta = choices.first?["delta"] as? [String: Any],
                           let content = delta["content"] as? String, !content.isEmpty {
                            continuation.yield(.delta(content))
                        }
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    // MARK: History

    static func conversations(userId: String) async throws -> [Conversation] {
        try await Supabase.shared.select("conversations", [
            .init(name: "select", value: "id,title,updated_at"),
            .init(name: "user_id", value: "eq.\(userId)"),
            .init(name: "order", value: "updated_at.desc"),
            .init(name: "limit", value: "100"),
        ])
    }

    static func messages(conversationId: String) async throws -> [StoredMessage] {
        try await Supabase.shared.select("messages", [
            .init(name: "select", value: "id,role,content,mode,source_refs,created_at"),
            .init(name: "conversation_id", value: "eq.\(conversationId)"),
            .init(name: "order", value: "created_at.asc"),
        ])
    }

    static func createConversation(userId: String, title: String) async throws -> String {
        let rows = try await Supabase.shared.insert("conversations", ["user_id": userId, "title": title])
        guard let id = rows.first?["id"]?.string else { throw SupabaseError(message: "Could not save the chat.") }
        return id
    }

    static func saveMessage(userId: String, conversationId: String, role: String, content: String,
                            mode: String?, sources: [WebSource]) async {
        var row: [String: Any] = ["conversation_id": conversationId, "user_id": userId, "role": role, "content": content]
        row["mode"] = mode ?? NSNull()
        if !sources.isEmpty {
            row["source_refs"] = sources.map { ["title": $0.title, "url": $0.url, "image": $0.image as Any? ?? NSNull()] }
        }
        _ = try? await Supabase.shared.insert("messages", row)
    }

    static func touch(_ id: String) async {
        let now = ISO8601DateFormatter().string(from: Date())
        try? await Supabase.shared.update("conversations", ["updated_at": now], [.init(name: "id", value: "eq.\(id)")])
    }

    static func deleteConversation(_ id: String) async throws {
        try await Supabase.shared.delete("conversations", [.init(name: "id", value: "eq.\(id)")])
    }

    static func notesUsedToday(userId: String) async -> Int {
        let start = Calendar.current.startOfDay(for: Date())
        let iso = ISO8601DateFormatter().string(from: start)
        return (try? await Supabase.shared.count("messages", [
            .init(name: "select", value: "id"),
            .init(name: "user_id", value: "eq.\(userId)"),
            .init(name: "role", value: "eq.assistant"),
            .init(name: "mode", value: "eq.Detailed+"),
            .init(name: "created_at", value: "gte.\(iso)"),
        ])) ?? 0
    }
}

enum LibraryService {
    static let maxBytes = 50 * 1_048_576

    static func list() async throws -> [LibraryDocument] {
        try await Supabase.shared.select("documents", [
            .init(name: "select", value: "id,file_name,file_size,page_count,extract_status,extract_error,created_at"),
            .init(name: "order", value: "created_at.desc"),
        ])
    }

    /// Uploads a PDF, records it, and runs server-side extraction.
    static func upload(fileURL: URL, userId: String) async throws {
        let scoped = fileURL.startAccessingSecurityScopedResource()
        defer { if scoped { fileURL.stopAccessingSecurityScopedResource() } }
        let name = fileURL.lastPathComponent
        let data = try Data(contentsOf: fileURL)
        if data.count > maxBytes {
            throw SupabaseError(message: "\(name) is over 50 MB. Upload large PDFs at gd1.online, or split the file.")
        }
        let safe = name.replacingOccurrences(of: "[^A-Za-z0-9_.-]+", with: "_", options: .regularExpression)
        let path = "\(userId)/\(Int(Date().timeIntervalSince1970 * 1000))-\(UUID().uuidString.prefix(8))-\(safe)"
        try await Supabase.shared.upload(bucket: "documents", path: path, data: data, contentType: "application/pdf")
        let rows: [[String: JSONValue]]
        do {
            rows = try await Supabase.shared.insert("documents", [
                "user_id": userId, "file_name": name, "storage_path": path,
                "file_type": "application/pdf", "file_size": data.count, "extract_status": "pending",
            ])
        } catch {
            try? await Supabase.shared.remove(bucket: "documents", paths: [path])
            throw SupabaseError(message: "Could not save \(name).")
        }
        guard let id = rows.first?["id"]?.string else { return }
        let (body, resp) = try await Supabase.shared.invoke("extract-pdf", body: ["documentId": id], timeout: 180)
        if !(200..<300).contains(resp.statusCode) {
            let obj = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
            if obj?["status"] as? String == "rejected" { return }
            throw SupabaseError(message: (obj?["error"] as? String) ?? "Processing \(name) failed.")
        }
    }

    static func delete(_ id: String) async throws {
        struct Row: Decodable { let storage_path: String? }
        let rows: [Row] = try await Supabase.shared.select("documents", [
            .init(name: "select", value: "storage_path"), .init(name: "id", value: "eq.\(id)"),
        ])
        if let p = rows.first?.storage_path { try? await Supabase.shared.remove(bucket: "documents", paths: [p]) }
        try await Supabase.shared.delete("documents", [.init(name: "id", value: "eq.\(id)")])
    }
}
