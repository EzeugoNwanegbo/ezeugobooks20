import SwiftUI

@main
struct GandDApp: App {
    @State private var app = AppState()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(app)
                .tint(Theme.copper)
                .preferredColorScheme(.dark)
                .task { await app.start() }
        }
    }
}

struct RootView: View {
    @Environment(AppState.self) private var app

    var body: some View {
        Group {
            switch app.phase {
            case .loading:
                ZStack {
                    Theme.black.ignoresSafeArea()
                    VStack(spacing: 20) {
                        Image("BrandLogo").resizable().scaledToFit().frame(width: 150)
                        ProgressView()
                    }
                }
            case .signedOut: AuthView()
            case .onboarding: OnboardingView()
            case .ready: MainTabs()
            }
        }
        .animation(.default, value: app.phase)
    }
}

struct MainTabs: View {
    var body: some View {
        TabView {
            Tab("Ask", systemImage: "bubble.left.and.text.bubble.right") { ChatView() }
            Tab("Library", systemImage: "books.vertical") { LibraryView() }
            Tab("Settings", systemImage: "gearshape") { SettingsView() }
        }
    }
}
