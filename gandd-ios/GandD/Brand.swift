import CoreText
import SwiftUI

// The G&D mark, drawn from real glyph outlines (the bold system typeface,
// tightly spaced) instead of a bitmap. It is sharp at any size, takes any
// colour, and - because it is a path - can be traced for the loading screen.

/// The outline of "G&D" as a SwiftUI shape, scaled to fit its frame.
struct GlyphShape: Shape {
    var text = "G&D"

    func path(in rect: CGRect) -> Path {
        let raw = Self.outline(text)
        let box = raw.boundingBoxOfPath
        guard box.width > 0, box.height > 0 else { return Path() }
        let scale = min(rect.width / box.width, rect.height / box.height)
        // Flip y (Core Text is y-up), scale to fit, centre in the rect.
        var t = CGAffineTransform.identity
            .translatedBy(x: rect.midX, y: rect.midY)
            .scaledBy(x: scale, y: -scale)
            .translatedBy(x: -box.midX, y: -box.midY)
        return Path(raw.copy(using: &t) ?? raw)
    }

    private static var cache: [String: CGPath] = [:]

    static func outline(_ text: String) -> CGPath {
        if let hit = cache[text] { return hit }
        let font = UIFont.systemFont(ofSize: 200, weight: .heavy) as CTFont
        let attr = NSAttributedString(string: text, attributes: [.font: font, .kern: -4])
        let line = CTLineCreateWithAttributedString(attr)
        let path = CGMutablePath()
        let runs = CTLineGetGlyphRuns(line) as! [CTRun]
        for run in runs {
            let attrs = CTRunGetAttributes(run) as! [NSAttributedString.Key: Any]
            let runFont = attrs[.font].map { $0 as! CTFont } ?? font
            let count = CTRunGetGlyphCount(run)
            var glyphs = [CGGlyph](repeating: 0, count: count)
            var points = [CGPoint](repeating: .zero, count: count)
            CTRunGetGlyphs(run, CFRange(location: 0, length: count), &glyphs)
            CTRunGetPositions(run, CFRange(location: 0, length: count), &points)
            for i in 0..<count {
                guard let g = CTFontCreatePathForGlyph(runFont, glyphs[i], nil) else { continue }
                path.addPath(g, transform: CGAffineTransform(translationX: points[i].x, y: points[i].y))
            }
        }
        cache[text] = path
        return path
    }
}

/// The app mark: bold "G&D" on a rounded copper tile.
struct BrandMark: View {
    var size: CGFloat = 44

    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.27, style: .continuous)
            .fill(Theme.copper)
            .overlay(
                GlyphShape()
                    .fill(Theme.onCopper)
                    .padding(.horizontal, size * 0.17)
            )
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

/// The full logo: the mark beside "G&D" and a quiet "Study AI".
struct BrandWordmark: View {
    var width: CGFloat = 200
    var color: Color = Theme.bone

    var body: some View {
        let mark = width * 0.3
        HStack(spacing: mark * 0.32) {
            BrandMark(size: mark)
            VStack(alignment: .leading, spacing: 0) {
                Text("G&D")
                    .font(.system(size: mark * 0.52, weight: .heavy))
                    .tracking(-0.6)
                    .foregroundStyle(color)
                Text("Study AI")
                    .font(.system(size: mark * 0.27, weight: .medium))
                    .foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("G&D Study AI")
    }
}

/// Loading screen: the letters are traced in copper, filled in, then traced
/// again - calm, on brand, and obviously alive.
struct TracingLoader: View {
    var caption: String?
    @State private var progress: CGFloat = 0
    @State private var filled = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            Theme.black.ignoresSafeArea()
            RadialGradient(colors: [Theme.copper.opacity(0.14), .clear],
                           center: .center, startRadius: 10, endRadius: 280)
                .ignoresSafeArea()
            VStack(spacing: 28) {
                ZStack {
                    GlyphShape()
                        .fill(Theme.paleOak)
                        .opacity(filled ? 1 : 0)
                    GlyphShape()
                        .trim(from: 0, to: progress)
                        .stroke(Theme.copper, style: StrokeStyle(lineWidth: 2.2, lineCap: .round, lineJoin: .round))
                }
                .frame(width: 180, height: 64)
                if let caption {
                    Text(caption)
                        .font(.subheadline)
                        .foregroundStyle(Theme.muted)
                        .transition(.opacity)
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(caption ?? "Loading")
        .task { await loop() }
    }

    private func loop() async {
        if reduceMotion {
            progress = 1; filled = true
            return
        }
        while !Task.isCancelled {
            progress = 0; filled = false
            withAnimation(.easeInOut(duration: 1.6)) { progress = 1 }
            try? await Task.sleep(for: .seconds(1.6))
            withAnimation(.easeIn(duration: 0.45)) { filled = true }
            try? await Task.sleep(for: .seconds(1.1))
            withAnimation(.easeOut(duration: 0.35)) { filled = false; progress = 0 }
            try? await Task.sleep(for: .seconds(0.4))
        }
    }
}

#Preview("Loader") { TracingLoader(caption: "Setting up your account") }
#Preview("Wordmark") { BrandWordmark().padding().background(Theme.black) }
