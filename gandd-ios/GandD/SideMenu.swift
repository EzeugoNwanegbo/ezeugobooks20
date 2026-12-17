import SwiftUI

/// Slides in from the left of the Ask screen: a new chat, your recent chats,
/// and - at the bottom - you and Settings.
struct SideMenu: View {
    @Environment(AppState.self) private var app
    @State private var items: [Conversation] = []
    @State private var loading = true
    @State private var query = ""

    private var filtered: [Conversation] {
        let q = query.trimmingCharacters(in: .whitespaces)
        return q.isEmpty ? items : items.filter { $0.title.localizedCaseInsensitiveContains(q) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                BrandWordmark(width: 136)
                Spacer()
                Button { close() } label: {
                    Image(systemName: "xmark").font(.body.weight(.semibold)).foregroundStyle(Theme.muted)
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("Close menu")
            }
            .padding(.horizontal, 18)
            .padding(.top, 8)

            Button {
                app.newChatRequests += 1
                app.tab = .ask
                close()
            } label: {
                Label("New chat", systemImage: "square.and.pencil")
                    .font(.body.weight(.semibold))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 14).frame(height: 46)
                    .background(Theme.elevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .foregroundStyle(Theme.bone)
            .padding(.horizontal, 14)
            .padding(.top, 12)

            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(Theme.muted)
                TextField("Search chats", text: $query).textInputAutocapitalization(.never)
            }
            .padding(.horizontal, 12).frame(height: 40)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .padding(.horizontal, 14)
            .padding(.top, 10)

            Text("Recent chats")
                .font(.caption.weight(.semibold)).foregroundStyle(Theme.muted)
                .textCase(.uppercase)
                .padding(.horizontal, 20).padding(.top, 18).padding(.bottom, 6)

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    if loading {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 24)
                    } else if filtered.isEmpty {
                        Text(query.isEmpty ? "Your chats will appear here." : "No chats match your search.")
                            .font(.subheadline).foregroundStyle(Theme.muted)
                            .padding(.horizontal, 20).padding(.top, 8)
                    }
                    ForEach(filtered) { c in
                        Button {
                            app.conversationToOpen = c
                            app.tab = .ask
                            close()
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(c.title).lineLimit(1).foregroundStyle(Theme.bone)
                                if let d = c.updatedDate {
                                    Text(d, style: .relative).font(.caption).foregroundStyle(Theme.muted)
                                }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 20).padding(.vertical, 9)
                            .contentShape(Rectangle())
                        }
                        .contextMenu {
                            Button(role: .destructive) {
                                items.removeAll { $0.id == c.id }
                                Task { try? await ChatService.deleteConversation(c.id) }
                            } label: { Label("Delete chat", systemImage: "trash") }
                        }
                    }
                }
            }

            Divider().overlay(Theme.elevated)

            Button {
                close()
                app.showSettings = true
            } label: {
                HStack(spacing: 12) {
                    Text(initials).font(.subheadline.bold()).foregroundStyle(Theme.onCopper)
                        .frame(width: 36, height: 36).background(Theme.copper, in: Circle())
                    VStack(alignment: .leading, spacing: 1) {
                        Text(app.profile.name ?? "Student").font(.subheadline.weight(.semibold))
                            .foregroundStyle(Theme.bone).lineLimit(1)
                        Text("Settings").font(.caption).foregroundStyle(Theme.muted)
                    }
                    Spacer()
                    Image(systemName: "gearshape").foregroundStyle(Theme.muted)
                }
                .padding(.horizontal, 18).padding(.vertical, 12)
                .contentShape(Rectangle())
            }
            .accessibilityLabel("Settings")
        }
        .frame(width: min(320, UIScreen.main.bounds.width * 0.84))
        .frame(maxHeight: .infinity)
        .background(Theme.black.ignoresSafeArea())
        .overlay(alignment: .trailing) { Rectangle().fill(Theme.elevated).frame(width: 0.5).ignoresSafeArea() }
        .gesture(DragGesture().onEnded { if $0.translation.width < -60 { close() } })
        .task {
            if let uid = app.userId { items = (try? await ChatService.conversations(userId: uid)) ?? [] }
            loading = false
        }
    }

    private var initials: String {
        let parts = (app.profile.name ?? "S").split(separator: " ")
        return parts.prefix(2).compactMap(\.first).map(String.init).joined().uppercased()
    }

    private func close() { withAnimation(.snappy) { app.menuOpen = false } }
}
