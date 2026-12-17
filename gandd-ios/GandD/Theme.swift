import SwiftUI

// G&D's five colours (same tokens as the website), applied the iOS way:
// system font, system materials, and copper as the app-wide tint.
enum Theme {
    static let black = Color(hex: 0x070707)
    static let surface = Color(hex: 0x131211)
    static let elevated = Color(hex: 0x1E1D1B)
    static let bone = Color(hex: 0xE9E0D1)
    static let paleOak = Color(hex: 0xD5C9AE)
    static let muted = Color(hex: 0xA79C88)
    static let copper = Color(hex: 0xFFB020)
    static let onCopper = Color(hex: 0x0E0B08)
}

extension Color {
    init(hex: UInt32) {
        self.init(.sRGB,
                  red: Double((hex >> 16) & 0xFF) / 255,
                  green: Double((hex >> 8) & 0xFF) / 255,
                  blue: Double(hex & 0xFF) / 255)
    }
}

struct PrimaryButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .frame(maxWidth: .infinity, minHeight: 50)
            .foregroundStyle(Theme.onCopper)
            .background(Theme.copper.opacity(configuration.isPressed ? 0.8 : 1),
                        in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

struct SecondaryButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .frame(maxWidth: .infinity, minHeight: 50)
            .foregroundStyle(Theme.bone)
            .background(Theme.elevated.opacity(configuration.isPressed ? 0.7 : 1),
                        in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}
