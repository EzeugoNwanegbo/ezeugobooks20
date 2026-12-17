import AuthenticationServices
import CryptoKit
import SwiftUI

struct AuthView: View {
    @Environment(AppState.self) private var app
    @State private var isSignup = false
    @State private var email = ""
    @State private var password = ""
    @State private var busy = false
    @State private var notice: String?
    @State private var error: String?
    @State private var nonce = ""
    @State private var webAuth = WebAuthPresenter()

    var body: some View {
        ScrollView {
            VStack(spacing: 28) {
                VStack(spacing: 18) {
                    BrandWordmark(width: 210)
                    VStack(spacing: 6) {
                        Text(isSignup ? "Create your account" : "Welcome back")
                            .font(.title2.weight(.semibold))
                            .foregroundStyle(Theme.bone)
                        Text("Answers from your own textbooks, with the page they came from.")
                            .font(.subheadline)
                            .foregroundStyle(Theme.muted)
                            .multilineTextAlignment(.center)
                    }
                }
                .padding(.top, 64)
                .padding(.bottom, 4)

                VStack(spacing: 12) {
                    SignInWithAppleButton(isSignup ? .signUp : .signIn) { request in
                        nonce = Self.randomNonce()
                        request.requestedScopes = [.fullName, .email]
                        request.nonce = Self.sha256(nonce)
                    } onCompletion: { result in
                        Task { await handleApple(result) }
                    }
                    .signInWithAppleButtonStyle(.white)
                    .frame(height: 50)
                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))

                    Button { Task { await google() } } label: {
                        Label(isSignup ? "Sign up with Google" : "Continue with Google", systemImage: "g.circle.fill")
                    }
                    .buttonStyle(SecondaryButtonStyle())
                }

                HStack {
                    Rectangle().frame(height: 0.5).foregroundStyle(.secondary)
                    Text("or use email").font(.footnote).foregroundStyle(.secondary)
                    Rectangle().frame(height: 0.5).foregroundStyle(.secondary)
                }

                VStack(spacing: 12) {
                    TextField("Email", text: $email)
                        .textContentType(.emailAddress).keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .padding(14).background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
                    SecureField("Password", text: $password)
                        .textContentType(isSignup ? .newPassword : .password)
                        .padding(14).background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
                    Button { Task { await emailAuth() } } label: {
                        Text(isSignup ? "Create account" : "Sign in")
                    }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(busy)
                }

                if let notice { Text(notice).font(.footnote).foregroundStyle(Theme.paleOak).multilineTextAlignment(.center) }
                if let error { Text(error).font(.footnote).foregroundStyle(.red).multilineTextAlignment(.center) }

                Button(isSignup ? "Already have an account? Sign in" : "New here? Create an account") {
                    withAnimation { isSignup.toggle(); error = nil; notice = nil }
                }
                .font(.footnote.weight(.semibold))

                Link("Privacy policy", destination: URL(string: "https://gd1.online/privacy")!)
                    .font(.footnote).foregroundStyle(.secondary)
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 32)
        }
        .scrollDismissesKeyboard(.interactively)
        .background {
            ZStack {
                Theme.black
                RadialGradient(colors: [Theme.copper.opacity(0.16), .clear],
                               center: .top, startRadius: 0, endRadius: 420)
            }
            .ignoresSafeArea()
        }
        .overlay {
            if busy {
                TracingLoader(caption: isSignup ? "Creating your account" : "Signing you in")
                    .transition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.25), value: busy)
    }

    private func emailAuth() async {
        let e = email.trimmingCharacters(in: .whitespaces)
        guard !e.isEmpty, password.count >= 6 else {
            error = "Enter your email and a password of at least 6 characters."
            return
        }
        busy = true; error = nil; notice = nil
        defer { busy = false }
        do {
            if isSignup {
                if try await Supabase.shared.signUp(email: e, password: password) == nil {
                    notice = "Account created. Check your email to confirm it, then sign in here."
                    isSignup = false
                    password = ""
                    return
                }
            } else {
                _ = try await Supabase.shared.signIn(email: e, password: password)
            }
            await app.signedIn()
        } catch {
            let msg = error.localizedDescription
            self.error = msg == "Invalid login credentials"
                ? "Wrong email or password. If you joined G&D with Google, tap Sign in with Google instead."
                : msg
        }
    }

    private func handleApple(_ result: Result<ASAuthorization, Error>) async {
        switch result {
        case .failure(let err):
            let code = (err as? ASAuthorizationError)?.code
            if code == .canceled { return }
            // 1000 (.unknown) is what iOS returns when the build isn't signed
            // with a team that has the Sign in with Apple capability.
            error = code == .unknown
                ? "Sign in with Apple isn't set up in this test build yet. Please use Google or email."
                : err.localizedDescription
        case .success(let auth):
            guard let cred = auth.credential as? ASAuthorizationAppleIDCredential,
                  let tokenData = cred.identityToken, let token = String(data: tokenData, encoding: .utf8) else {
                error = "Apple did not return a sign-in token."
                return
            }
            do {
                busy = true
                defer { busy = false }
                _ = try await Supabase.shared.signInWithApple(idToken: token, nonce: nonce)
                // Apple shares the name only on the first sign-in, so keep it.
                let name = [cred.fullName?.givenName, cred.fullName?.familyName].compactMap { $0 }.joined(separator: " ")
                if !name.isEmpty { try? await Supabase.shared.updateUserMetadata(["full_name": name]) }
                await app.signedIn()
            } catch {
                let msg = error.localizedDescription
                self.error = msg.localizedCaseInsensitiveContains("provider")
                    ? "Sign in with Apple isn't switched on for G&D yet. Please use Google or email."
                    : msg
            }
        }
    }

    private func google() async {
        error = nil
        do {
            let url = Supabase.shared.googleAuthorizeURL(redirect: "gandd://auth")
            let callback = try await webAuth.start(url: url, scheme: "gandd")
            busy = true
            defer { busy = false }
            _ = try await Supabase.shared.completeOAuth(callback: callback)
            await app.signedIn()
        } catch {
            if (error as? ASWebAuthenticationSessionError)?.code != .canceledLogin {
                self.error = error.localizedDescription
            }
        }
    }

    static func randomNonce() -> String {
        (0..<32).map { _ in String("0123456789ABCDEFGHIJKLMNOPQRSTUVXYZabcdefghijklmnopqrstuvwxyz-._".randomElement()!) }.joined()
    }

    static func sha256(_ s: String) -> String {
        SHA256.hash(data: Data(s.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}

/// Runs Google sign-in in the system browser sheet (Google blocks embedded web views).
@MainActor
final class WebAuthPresenter: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var session: ASWebAuthenticationSession?

    func start(url: URL, scheme: String) async throws -> URL {
        try await withCheckedThrowingContinuation { cont in
            let s = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { callback, error in
                if let callback { cont.resume(returning: callback) }
                else { cont.resume(throwing: error ?? SupabaseError(message: "Sign-in was cancelled.")) }
            }
            s.presentationContextProvider = self
            s.prefersEphemeralWebBrowserSession = false
            session = s
            s.start()
        }
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first ?? ASPresentationAnchor()
        }
    }
}
