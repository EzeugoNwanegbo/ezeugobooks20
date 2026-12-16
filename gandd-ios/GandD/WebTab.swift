import SwiftUI
import WebKit

// Practice questions, Friends and Battle Royale live on the website for now.
// Each tab opens that gd1.online page inside the app, already signed in with
// the app's own session, and with the website's menus hidden so it reads as
// one screen of the app rather than a browser.

struct WebTab: View {
    let title: String
    let path: String
    @State private var loading = true
    @State private var reloadToken = 0
    @State private var ready = false

    var body: some View {
        NavigationStack {
            ZStack {
                Theme.black.ignoresSafeArea()
                if ready {
                    SignedInWebView(path: path, loading: $loading, reloadToken: reloadToken)
                        .ignoresSafeArea(edges: .bottom)
                        .opacity(loading ? 0 : 1)
                }
                if loading { TracingLoader(caption: "Opening \(title)") }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            // Renew the sign-in first if it is close to expiring, so the page
            // starts with a fresh one instead of renewing it itself at once.
            .task {
                _ = try? await Supabase.shared.accessToken()
                ready = true
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { loading = true; reloadToken += 1 } label: { Image(systemName: "arrow.clockwise") }
                        .accessibilityLabel("Reload")
                }
            }
        }
    }
}

private struct SignedInWebView: UIViewRepresentable {
    let path: String
    @Binding var loading: Bool
    let reloadToken: Int

    static let site = URL(string: "https://gd1.online")!

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        let scripts = config.userContentController
        if let session = Self.sessionScript() {
            scripts.addUserScript(WKUserScript(source: session, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        scripts.addUserScript(WKUserScript(source: Self.chromeScript, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        let web = WKWebView(frame: .zero, configuration: config)
        web.isOpaque = false
        web.backgroundColor = UIColor(Theme.black)
        web.scrollView.backgroundColor = UIColor(Theme.black)
        web.allowsBackForwardNavigationGestures = true
        web.navigationDelegate = context.coordinator
        web.load(URLRequest(url: Self.site.appending(path: path)))
        context.coordinator.lastToken = reloadToken
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        if context.coordinator.lastToken != reloadToken {
            context.coordinator.lastToken = reloadToken
            web.load(URLRequest(url: Self.site.appending(path: path)))
        }
    }

    /// Hands the app's session to the website's Supabase client, which reads
    /// it from localStorage under its default key, before any page code runs.
    static func sessionScript() -> String? {
        guard let s = Supabase.shared.session,
              let ref = URL(string: Secrets.supabaseURL)?.host?.split(separator: ".").first else { return nil }
        var user: [String: Any] = ["id": s.user.id, "aud": "authenticated", "role": "authenticated"]
        if let email = s.user.email { user["email"] = email }
        let payload: [String: Any] = [
            "access_token": s.accessToken,
            "refresh_token": s.refreshToken,
            "expires_at": Int(s.expiresAt),
            "expires_in": max(0, Int(s.expiresAt - Date().timeIntervalSince1970)),
            "token_type": "bearer",
            "user": user,
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8),
              let quoted = try? JSONSerialization.data(withJSONObject: [json]),
              let arg = String(data: quoted, encoding: .utf8) else { return nil }
        return """
        try {
          localStorage.setItem("sb-\(ref)-auth-token", \(arg)[0]);
          localStorage.setItem("gd_native_app", "1");
          document.documentElement.classList.add("gd-native-app", "gd-in-ios-app");
        } catch (e) {}
        """
    }

    static var storageKey: String? {
        guard let ref = URL(string: Secrets.supabaseURL)?.host?.split(separator: ".").first else { return nil }
        return "sb-\(ref)-auth-token"
    }

    /// Hides the website's own top bar and side menu: the app supplies those.
    static let chromeScript = """
    (function () {
      var css = ".mobile-app-topbar, .gd-app-sidebar { display: none !important; }";
      var style = document.createElement("style");
      style.textContent = css;
      document.head.appendChild(style);
    })();
    """

    final class Coordinator: NSObject, WKNavigationDelegate {
        var parent: SignedInWebView
        var lastToken = 0
        init(_ parent: SignedInWebView) { self.parent = parent }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            // A short beat so the page's own first render happens behind the loader.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { self.parent.loading = false }
            syncSession(from: webView)
            // The page renews the sign-in on its own about hourly; pick that
            // up so the app never reuses a token the page has already spent.
            timer?.invalidate()
            timer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self, weak webView] _ in
                guard let webView else { return }
                self?.syncSession(from: webView)
            }
        }

        private var timer: Timer?
        deinit { timer?.invalidate() }

        /// If the page renewed the session, the app adopts the new tokens.
        func syncSession(from webView: WKWebView) {
            guard let key = SignedInWebView.storageKey else { return }
            webView.evaluateJavaScript("localStorage.getItem('\(key)')") { result, _ in
                guard let json = result as? String, let data = json.data(using: .utf8),
                      let fresh = try? JSONDecoder().decode(Session.self, from: data),
                      let current = Supabase.shared.session,
                      fresh.user.id == current.user.id,
                      fresh.refreshToken != current.refreshToken,
                      fresh.expiresAt >= current.expiresAt else { return }
                Supabase.shared.setSession(fresh)
            }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            parent.loading = false
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            parent.loading = false
        }

        // Links that leave gd1.online open in Safari, not inside the tab.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if let url = action.request.url, let host = url.host,
               action.navigationType == .linkActivated, !host.hasSuffix("gd1.online") {
                UIApplication.shared.open(url)
                decisionHandler(.cancel)
                return
            }
            decisionHandler(.allow)
        }
    }
}
