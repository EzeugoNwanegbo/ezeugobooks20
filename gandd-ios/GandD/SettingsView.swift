import SwiftUI

struct SettingsView: View {
    @Environment(AppState.self) private var app
    @State private var confirmSignOut = false
    @State private var confirmDelete = false
    @State private var deleting = false
    @State private var error: String?
    /// True when opened from the side menu as a sheet.
    var showsDone = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 14) {
                        Text(initials).font(.title2.bold()).foregroundStyle(Theme.onCopper)
                            .frame(width: 56, height: 56).background(Theme.copper, in: Circle())
                        VStack(alignment: .leading, spacing: 2) {
                            Text(app.profile.name ?? "Student").font(.headline)
                            if let email = app.email { Text(email).font(.subheadline).foregroundStyle(.secondary) }
                        }
                    }
                    .padding(.vertical, 4)
                }

                Section("Studies") {
                    row("University", app.profile.text("university"))
                    row("Year", app.profile.text("year"))
                    row("WhatsApp", app.profile.text("phone"))
                    row("Answer style", app.profile.text("preferred_mode"))
                }

                Section("Stats") {
                    row("Points", app.profile["points"]?.number.map { String(Int($0)) })
                    row("Current streak", app.profile["current_streak"]?.number.map { "\(Int($0)) days" })
                }

                Section("More") {
                    Link(destination: URL(string: "https://gd1.online")!) {
                        Label("G&D on the web", systemImage: "safari")
                    }
                    Link(destination: URL(string: "https://gd1.online/privacy")!) {
                        Label("Privacy policy", systemImage: "hand.raised")
                    }
                    Link(destination: URL(string: "mailto:nwanegboezeugo@gmail.com?subject=G%26D%20feedback")!) {
                        Label("Send feedback", systemImage: "envelope")
                    }
                }

                Section {
                    Button("Sign out") { confirmSignOut = true }
                }

                Section {
                    Button(role: .destructive) { confirmDelete = true } label: {
                        if deleting { ProgressView() } else { Text("Delete account") }
                    }
                } footer: {
                    Text("Permanently deletes your profile, documents, chats and study data. This can't be undone.")
                }

                if let error { Section { Text(error).foregroundStyle(.red) } }
            }
            .navigationTitle("Settings")
            .toolbar {
                if showsDone {
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
                }
            }
            .confirmationDialog("Sign out of G&D?", isPresented: $confirmSignOut, titleVisibility: .visible) {
                Button("Sign out", role: .destructive) { Task { await app.signOut() } }
            }
            .alert("Delete your account?", isPresented: $confirmDelete) {
                Button("Delete", role: .destructive) { Task { await delete() } }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("All your documents, chats and progress will be removed immediately.")
            }
        }
    }

    private var initials: String {
        let parts = (app.profile.name ?? "G").split(separator: " ").prefix(2)
        return parts.compactMap { $0.first.map(String.init) }.joined().uppercased()
    }

    private func row(_ label: String, _ value: String?) -> some View {
        LabeledContent(label, value: (value?.isEmpty == false ? value : nil) ?? "—")
    }

    private func delete() async {
        deleting = true
        defer { deleting = false }
        do { try await app.deleteAccount() } catch { self.error = error.localizedDescription }
    }
}
