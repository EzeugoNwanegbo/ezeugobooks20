import CoreText
import SwiftUI

// The G&D wordmark, drawn from real glyph outlines (Didot, which ships with
// iOS and matches the logo's high-contrast serif) instead of a bitmap. It is
// sharp at any size, takes any colour, and - because it is a path - can be
// traced stroke by stroke for the loading screen.

/// The outline of "G&D" as a SwiftUI shape, scaled to fit its frame.
struct GlyphShape: Shape {
    var text = "G&D"
    var fontName = "Didot"

    func path(in rect: CGRect) -> Path {
        let raw = Self.outline(text, fontName)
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

    static func outline(_ text: String, _ fontName: String) -> CGPath {
        let key = "\(fontName)|\(text)"
        if let hit = cache[key] { return hit }
        let font = CTFontCreateWithName(fontName as CFString, 200, nil)
        let attr = NSAttributedString(string: text, attributes: [.font: font])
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
        cache[key] = path
        return path
    }
}

/// The full logo: "G&D" over a ruled "STUDY AI" line.
struct BrandWordmark: View {
    var width: CGFloat = 200
    var color: Color = Theme.paleOak

    var body: some View {
        VStack(spacing: width * 0.07) {
            GlyphShape()
                .fill(color)
                .frame(width: width, height: width * 0.36)
            HStack(spacing: 10) {
                Rectangle().fill(color.opacity(0.7)).frame(width: width * 0.12, height: 1)
                Text("STUDY AI")
                    .font(.system(size: max(10, width * 0.065), weight: .medium))
                    .tracking(width * 0.03)
                    .foregroundStyle(color)
                Rectangle().fill(color.opacity(0.7)).frame(width: width * 0.12, height: 1)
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
                        .stroke(Theme.copper, style: StrokeStyle(lineWidth: 1.6, lineCap: .round, lineJoin: .round))
                }
                .frame(width: 210, height: 76)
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
