import SwiftUI

/// Renders the chat function's Markdown: headings, bullet and numbered lists,
/// quotes, code blocks and tables (as monospaced text), with inline bold,
/// italics, code and links handled by AttributedString.
struct MarkdownText: View {
    private let blocks: [Block]

    init(_ source: String) { blocks = Self.parse(source) }

    enum Block: Hashable {
        case heading(Int, String), paragraph(String), bullet(String), numbered(String, String)
        case quote(String), code(String)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                view(for: block)
            }
        }
        .textSelection(.enabled)
    }

    @ViewBuilder
    private func view(for block: Block) -> some View {
        switch block {
        case .heading(let level, let text):
            inline(text).font(level <= 1 ? .title3.bold() : level == 2 ? .headline : .subheadline.bold())
                .foregroundStyle(Theme.bone).padding(.top, 4)
        case .paragraph(let text):
            inline(text)
        case .bullet(let text):
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("•").foregroundStyle(Theme.copper)
                inline(text)
            }
        case .numbered(let n, let text):
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(n).foregroundStyle(Theme.copper).monospacedDigit()
                inline(text)
            }
        case .quote(let text):
            inline(text).foregroundStyle(Theme.paleOak)
                .padding(.leading, 10)
                .overlay(alignment: .leading) { Rectangle().fill(Theme.copper).frame(width: 2) }
        case .code(let text):
            ScrollView(.horizontal, showsIndicators: false) {
                Text(text).font(.footnote.monospaced()).padding(10)
            }
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 10))
        }
    }

    private func inline(_ s: String) -> Text {
        let opts = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        let attr = (try? AttributedString(markdown: s, options: opts)) ?? AttributedString(s)
        return Text(attr)
    }

    static func parse(_ source: String) -> [Block] {
        var blocks: [Block] = []
        var para: [String] = []
        var code: [String]? = nil
        var table: [String] = []

        func flushPara() {
            if !para.isEmpty { blocks.append(.paragraph(para.joined(separator: " "))); para = [] }
        }
        func flushTable() {
            if !table.isEmpty { blocks.append(.code(table.joined(separator: "\n"))); table = [] }
        }

        for raw in source.components(separatedBy: "\n") {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("```") {
                if let c = code { blocks.append(.code(c.joined(separator: "\n"))); code = nil }
                else { flushPara(); flushTable(); code = [] }
                continue
            }
            if code != nil { code!.append(raw); continue }
            if line.hasPrefix("|") {
                flushPara()
                if !line.replacingOccurrences(of: "[|:\\- ]", with: "", options: .regularExpression).isEmpty {
                    table.append(line)
                }
                continue
            }
            flushTable()
            if line.isEmpty { flushPara(); continue }
            if line.allSatisfy({ $0 == "-" || $0 == "*" || $0 == "_" }) && line.count >= 3 { flushPara(); continue }
            if let m = line.firstMatch(of: /^(#{1,6})\s+(.*)$/) {
                flushPara(); blocks.append(.heading(m.1.count, String(m.2)))
            } else if let m = line.firstMatch(of: /^[-*•]\s+(.*)$/) {
                flushPara(); blocks.append(.bullet(String(m.1)))
            } else if let m = line.firstMatch(of: /^(\d+[.)])\s+(.*)$/) {
                flushPara(); blocks.append(.numbered(String(m.1), String(m.2)))
            } else if let m = line.firstMatch(of: /^>\s?(.*)$/) {
                flushPara(); blocks.append(.quote(String(m.1)))
            } else {
                para.append(line)
            }
        }
        if let c = code { blocks.append(.code(c.joined(separator: "\n"))) }
        flushTable()
        flushPara()
        return blocks
    }
}
