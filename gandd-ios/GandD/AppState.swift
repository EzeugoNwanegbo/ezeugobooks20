import Foundation
import Observation

@MainActor
@Observable
final class AppState {
    enum Phase { case loading, signedOut, onboarding, ready }

    var phase: Phase = .loading
    var profile: Profile = [:]
    var errorMessage: String?

    // Navigation shared by the tab bar and the side menu.
    enum AppTab: Hashable { case ask, library, practice, friends, battle }
    var tab: AppTab = .ask
    var menuOpen = false
    var showSettings = false
    /// Set by the side menu; the Ask screen opens it and clears it.
    var conversationToOpen: Conversation?
    /// Bumped by the side menu's "New chat"; the Ask screen starts a new chat.
    var newChatRequests = 0

    private let sb = Supabase.shared
    var userId: String? { sb.session?.user.id }
    var email: String? { sb.session?.user.email }

    func start() async {
        guard sb.session != nil else { phase = .signedOut; return }
        await loadProfile()
    }

    func signedIn() async {
        phase = .loading
        await loadProfile()
    }

    func loadProfile() async {
        guard let uid = userId else { phase = .signedOut; return }
        do {
            let rows: [Profile] = try await sb.select("user_profiles", [
                .init(name: "id", value: "eq.\(uid)"), .init(name: "select", value: "*"),
            ])
            if let row = rows.first {
                profile = row
            } else {
                // First sign-in from this account: create the row the website expects.
                let meta = sb.session?.user.userMetadata
                let name = meta?["full_name"]?.string ?? meta?["name"]?.string ?? ""
                let created = try await sb.insert("user_profiles", ["id": uid, "name": name])
                profile = created.first ?? ["id": .string(uid), "name": .string(name)]
            }
            phase = profile.onboarded ? .ready : .onboarding
        } catch {
            if sb.session == nil { phase = .signedOut; return }
            errorMessage = error.localizedDescription
            phase = .signedOut
        }
    }

    func signOut() async {
        await sb.signOut()
        profile = [:]
        phase = .signedOut
    }

    func deleteAccount() async throws {
        let (data, resp) = try await sb.invoke("delete-account", body: [:])
        try Supabase.check(resp, data)
        await signOut()
    }
}
