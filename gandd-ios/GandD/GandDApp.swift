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
                TracingLoader()
            case .signedOut: AuthView()
            case .onboarding: OnboardingView()
            case .ready: MainTabs()
            }
        }
        .animation(.default, value: app.phase)
    }
}

struct MainTabs: View {
    @Environment(AppState.self) private var app

    var body: some View {
        @Bindable var app = app
        ZStack(alignment: .leading) {
            TabView(selection: $app.tab) {
                Tab("Ask", systemImage: "bubble.left.and.text.bubble.right", value: AppState.AppTab.ask) { ChatView() }
                Tab("Library", systemImage: "books.vertical", value: AppState.AppTab.library) { LibraryView() }
                Tab("Practice", systemImage: "checklist", value: AppState.AppTab.practice) {
                    WebTab(title: "Practice questions", path: "app/practice")
                }
                Tab("Friends", systemImage: "person.badge.plus", value: AppState.AppTab.friends) {
                    WebTab(title: "Add friends", path: "app/friends-add")
                }
                Tab("Battle", systemImage: "trophy", value: AppState.AppTab.battle) {
                    WebTab(title: "Battle Royale", path: "app/battle-royale")
                }
            }

            if app.menuOpen {
                Color.black.opacity(0.5)
                    .ignoresSafeArea()
                    .onTapGesture { withAnimation(.snappy) { app.menuOpen = false } }
                    .transition(.opacity)
                SideMenu()
                    .transition(.move(edge: .leading))
            }
        }
        .sheet(isPresented: $app.showSettings) {
            SettingsView(showsDone: true)
        }
    }
}
