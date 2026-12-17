import SwiftUI

// The G&D mark, drawn from real glyph outlines (Inter Extra Bold) instead of a bitmap. It is sharp at any size, takes any
// colour, and - because it is a path - can be traced for the loading screen.

/// The outline of "G&D" as a SwiftUI shape, scaled to fit its frame.
/// Uses the shared Inter Extra Bold outline (MarkOutline.swift), so the app,
/// the website and Android all draw the exact same letters.
struct GlyphShape: Shape {
    func path(in rect: CGRect) -> Path {
        let w = MarkOutline.width, h = MarkOutline.height
        let scale = min(rect.width / w, rect.height / h)
        var t = CGAffineTransform.identity
            .translatedBy(x: rect.midX - w * scale / 2, y: rect.midY - h * scale / 2)
            .scaledBy(x: scale, y: scale)
        return Path(MarkOutline.path.copy(using: &t) ?? MarkOutline.path)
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
                GlyphShape()
                    .fill(color)
                    .frame(width: mark * 0.4 * MarkOutline.width / 100, height: mark * 0.4)
                    .padding(.bottom, mark * 0.06)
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
