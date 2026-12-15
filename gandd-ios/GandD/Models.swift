import Foundation

/// Any JSON value. Used for the profile row, which the chat function receives
/// whole, so every column the website relies on passes through untouched.
enum JSONValue: Codable, Hashable {
    case string(String), number(Double), bool(Bool), array([JSONValue]), object([String: JSONValue]), null

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([JSONValue].self) { self = .array(a) }
        else { self = .object(try c.decode([String: JSONValue].self)) }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let s): try c.encode(s)
        case .number(let n): try c.encode(n)
        case .bool(let b): try c.encode(b)
        case .array(let a): try c.encode(a)
        case .object(let o): try c.encode(o)
        case .null: try c.encodeNil()
        }
    }

    var string: String? { if case .string(let s) = self { return s }; return nil }
    var bool: Bool? { if case .bool(let b) = self { return b }; return nil }
    var number: Double? { if case .number(let n) = self { return n }; return nil }
}

typealias Profile = [String: JSONValue]

extension Dictionary where Key == String, Value == JSONValue {
    var name: String? { self["name"]?.string }
    var onboarded: Bool { self["onboarded"]?.bool ?? false }
    func text(_ key: String) -> String? { self[key]?.string }
}

struct LibraryDocument: Codable, Identifiable, Hashable {
    let id: String
    let fileName: String
    let fileSize: Double?
    let pageCount: Int?
    let extractStatus: String?
    let extractError: String?
    let createdAt: String

    enum CodingKeys: String, CodingKey {
        case id
        case fileName = "file_name"
        case fileSize = "file_size"
        case pageCount = "page_count"
        case extractStatus = "extract_status"
        case extractError = "extract_error"
        case createdAt = "created_at"
    }

    var isReady: Bool { extractStatus == "ready" }

    var sizeLabel: String {
        guard let b = fileSize, b > 0 else { return "" }
        let mb = b / 1_048_576
        return mb >= 1 ? String(format: "%.1f MB", mb) : "\(max(1, Int(b / 1024))) KB"
    }
}

struct Conversation: Codable, Identifiable, Hashable {
    let id: String
    let title: String
    let updatedAt: String

    enum CodingKeys: String, CodingKey {
        case id, title
        case updatedAt = "updated_at"
    }

    var updatedDate: Date? { ISO8601.parse(updatedAt) }
}

struct WebSource: Codable, Hashable {
    let title: String
    let url: String
    let image: String?
}

struct StoredMessage: Codable {
    let id: String
    let role: String
    let content: String
    let mode: String?
    let sourceRefs: [WebSource]?

    enum CodingKeys: String, CodingKey {
        case id, role, content, mode
        case sourceRefs = "source_refs"
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        role = try c.decode(String.self, forKey: .role)
        content = try c.decode(String.self, forKey: .content)
        mode = try c.decodeIfPresent(String.self, forKey: .mode)
        // source_refs also holds document references on the web; keep only links.
        sourceRefs = try? c.decodeIfPresent([WebSource].self, forKey: .sourceRefs)
    }
}

enum ChatMode: String, CaseIterable, Identifiable {
    case simplified = "Simplified"
    case detailed = "Detailed"
    case detailedPlus = "Detailed+"
    case storytelling = "Storytelling"

    var id: String { rawValue }
    var label: String {
        switch self {
        case .simplified: "Simple"
        case .detailed: "Detailed"
        case .detailedPlus: "Notes"
        case .storytelling: "Story"
        }
    }
    var symbol: String {
        switch self {
        case .simplified: "text.alignleft"
        case .detailed: "text.justify.left"
        case .detailedPlus: "doc.text"
        case .storytelling: "book"
        }
    }
}

enum ISO8601 {
    static func parse(_ s: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: s) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: s)
    }
}
