import Foundation

// A small, dependency-free Supabase client: just the four services G&D uses
// (Auth, PostgREST, Storage, Edge Functions), spoken over plain HTTPS. It talks
// to the same project as the website and the Android app, so accounts,
// documents, chats and credits are shared across all three.

struct SupabaseError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

struct Session: Codable {
    var accessToken: String
    var refreshToken: String
    var expiresAt: Double
    var user: AuthUser

    enum CodingKeys: String, CodingKey {
        case accessToken = "access_token"
        case refreshToken = "refresh_token"
        case expiresAt = "expires_at"
        case expiresIn = "expires_in"
        case user
    }

    init(accessToken: String, refreshToken: String, expiresAt: Double, user: AuthUser) {
        self.accessToken = accessToken
        self.refreshToken = refreshToken
        self.expiresAt = expiresAt
        self.user = user
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        accessToken = try c.decode(String.self, forKey: .accessToken)
        refreshToken = try c.decode(String.self, forKey: .refreshToken)
        user = try c.decode(AuthUser.self, forKey: .user)
        if let at = try c.decodeIfPresent(Double.self, forKey: .expiresAt) {
            expiresAt = at
        } else {
            let inSeconds = try c.decodeIfPresent(Double.self, forKey: .expiresIn) ?? 3600
            expiresAt = Date().timeIntervalSince1970 + inSeconds
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(accessToken, forKey: .accessToken)
        try c.encode(refreshToken, forKey: .refreshToken)
        try c.encode(expiresAt, forKey: .expiresAt)
        try c.encode(user, forKey: .user)
    }
}

struct AuthUser: Codable {
    let id: String
    let email: String?
    let userMetadata: [String: JSONValue]?

    enum CodingKeys: String, CodingKey {
        case id, email
        case userMetadata = "user_metadata"
    }
}

final class Supabase: @unchecked Sendable {
    static let shared = Supabase()

    let baseURL = URL(string: Secrets.supabaseURL)!
    let anonKey = Secrets.supabaseAnonKey
    private let sessionKey = "gandd.session"
    private let lock = NSLock()
    private var _session: Session?

    var session: Session? {
        lock.lock(); defer { lock.unlock() }
        return _session
    }

    private init() {
        if let data = Keychain.read(sessionKey) {
            _session = try? JSONDecoder().decode(Session.self, from: data)
        }
    }

    func setSession(_ s: Session?) {
        lock.lock(); _session = s; lock.unlock()
        if let s, let data = try? JSONEncoder().encode(s) {
            Keychain.write(sessionKey, data)
        } else {
            Keychain.delete(sessionKey)
        }
    }

    // MARK: Auth

    func signIn(email: String, password: String) async throws -> Session {
        let s: Session = try await authPost("token?grant_type=password", ["email": email, "password": password])
        setSession(s)
        return s
    }

    /// Returns a session when the project auto-confirms, or nil when a
    /// confirmation email was sent instead.
    func signUp(email: String, password: String) async throws -> Session? {
        let data = try await authRaw("signup", ["email": email, "password": password])
        if let s = try? JSONDecoder().decode(Session.self, from: data) {
            setSession(s)
            return s
        }
        return nil
    }

    func signInWithApple(idToken: String, nonce: String) async throws -> Session {
        let s: Session = try await authPost(
            "token?grant_type=id_token",
            ["provider": "apple", "id_token": idToken, "nonce": nonce]
        )
        setSession(s)
        return s
    }

    /// Google sign-in finishes in a browser that redirects to gandd://auth#access_token=…
    func googleAuthorizeURL(redirect: String) -> URL {
        var c = URLComponents(url: baseURL.appendingPathComponent("auth/v1/authorize"), resolvingAgainstBaseURL: false)!
        c.queryItems = [
            URLQueryItem(name: "provider", value: "google"),
            URLQueryItem(name: "redirect_to", value: redirect),
        ]
        return c.url!
    }

    func completeOAuth(callback: URL) async throws -> Session {
        guard let fragment = callback.fragment ?? callback.query else {
            throw SupabaseError(message: "Sign-in did not return a session.")
        }
        var params: [String: String] = [:]
        for pair in fragment.split(separator: "&") {
            let kv = pair.split(separator: "=", maxSplits: 1).map(String.init)
            if kv.count == 2 { params[kv[0]] = kv[1].removingPercentEncoding ?? kv[1] }
        }
        if let err = params["error_description"] { throw SupabaseError(message: err.replacingOccurrences(of: "+", with: " ")) }
        guard let access = params["access_token"], let refresh = params["refresh_token"] else {
            throw SupabaseError(message: "Sign-in did not return a session.")
        }
        var req = URLRequest(url: baseURL.appendingPathComponent("auth/v1/user"))
        req.setValue(anonKey, forHTTPHeaderField: "apikey")
        req.setValue("Bearer \(access)", forHTTPHeaderField: "Authorization")
        let (data, resp) = try await URLSession.shared.data(for: req)
        try Self.check(resp, data)
        let user = try JSONDecoder().decode(AuthUser.self, from: data)
        let expiresIn = Double(params["expires_in"] ?? "3600") ?? 3600
        let s = Session(accessToken: access, refreshToken: refresh,
                        expiresAt: Date().timeIntervalSince1970 + expiresIn, user: user)
        setSession(s)
        return s
    }

    func updateUserMetadata(_ data: [String: Any]) async throws {
        var req = try await authed("auth/v1/user", method: "PUT")
        req.httpBody = try JSONSerialization.data(withJSONObject: ["data": data])
        let (d, r) = try await URLSession.shared.data(for: req)
        try Self.check(r, d)
    }

    func signOut() async {
        if let req = try? await authed("auth/v1/logout", method: "POST") {
            _ = try? await URLSession.shared.data(for: req)
        }
        setSession(nil)
    }

    /// A valid access token, refreshed first if it is about to expire.
    func accessToken() async throws -> String {
        guard var s = session else { throw SupabaseError(message: "Please sign in again.") }
        if s.expiresAt - 60 < Date().timeIntervalSince1970 {
            do {
                s = try await authPost("token?grant_type=refresh_token", ["refresh_token": s.refreshToken])
                setSession(s)
            } catch {
                setSession(nil)
                throw SupabaseError(message: "Your session expired. Please sign in again.")
            }
        }
        return s.accessToken
    }

    private func authRaw(_ path: String, _ body: [String: String]) async throws -> Data {
        var req = URLRequest(url: URL(string: "\(Secrets.supabaseURL)/auth/v1/\(path)")!)
        req.httpMethod = "POST"
        req.setValue(anonKey, forHTTPHeaderField: "apikey")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, resp) = try await URLSession.shared.data(for: req)
        try Self.check(resp, data)
        return data
    }

    private func authPost<T: Decodable>(_ path: String, _ body: [String: String]) async throws -> T {
        try JSONDecoder().decode(T.self, from: try await authRaw(path, body))
    }

    // MARK: Requests

    func authed(_ path: String, method: String = "GET", query: [URLQueryItem] = []) async throws -> URLRequest {
        var c = URLComponents(url: baseURL.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { c.queryItems = query }
        var req = URLRequest(url: c.url!)
        req.httpMethod = method
        req.setValue(anonKey, forHTTPHeaderField: "apikey")
        req.setValue("Bearer \(try await accessToken())", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        return req
    }

    static func check(_ resp: URLResponse, _ data: Data) throws {
        guard let http = resp as? HTTPURLResponse else { return }
        guard (200..<300).contains(http.statusCode) else {
            let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            let msg = (obj?["error_description"] ?? obj?["msg"] ?? obj?["message"] ?? obj?["error"]) as? String
            throw SupabaseError(message: msg ?? "Request failed (\(http.statusCode)).")
        }
    }

    // MARK: Database (PostgREST)

    /// Inserts and decodes the returned rows (for multi-row inserts that need their ids back).
    func insertReturning<T: Decodable>(_ table: String, _ rows: Any, select: String) async throws -> [T] {
        var req = try await authed("rest/v1/\(table)", method: "POST", query: [.init(name: "select", value: select)])
        req.setValue("return=representation", forHTTPHeaderField: "Prefer")
        req.httpBody = try JSONSerialization.data(withJSONObject: rows)
        let (data, resp) = try await URLSession.shared.data(for: req)
        try Self.check(resp, data)
        return try JSONDecoder().decode([T].self, from: data)
    }

    func select<T: Decodable>(_ table: String, _ query: [URLQueryItem]) async throws -> [T] {
        let req = try await authed("rest/v1/\(table)", query: query)
        let (data, resp) = try await URLSession.shared.data(for: req)
        try Self.check(resp, data)
        return try JSONDecoder().decode([T].self, from: data)
    }

    func count(_ table: String, _ query: [URLQueryItem]) async throws -> Int {
        var req = try await authed("rest/v1/\(table)", method: "HEAD", query: query)
        req.setValue("count=exact", forHTTPHeaderField: "Prefer")
        let (data, resp) = try await URLSession.shared.data(for: req)
        try Self.check(resp, data)
        let range = (resp as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Range") ?? ""
        return Int(range.split(separator: "/").last ?? "0") ?? 0
    }

    @discardableResult
    func insert(_ table: String, _ row: Any, upsert: Bool = false) async throws -> [[String: JSONValue]] {
        var req = try await authed("rest/v1/\(table)", method: "POST")
        req.setValue(upsert ? "return=representation,resolution=merge-duplicates" : "return=representation",
                     forHTTPHeaderField: "Prefer")
        req.httpBody = try JSONSerialization.data(withJSONObject: row)
        let (data, resp) = try await URLSession.shared.data(for: req)
        try Self.check(resp, data)
        return (try? JSONDecoder().decode([[String: JSONValue]].self, from: data)) ?? []
    }

    func update(_ table: String, _ values: [String: Any], _ filter: [URLQueryItem]) async throws {
        var req = try await authed("rest/v1/\(table)", method: "PATCH", query: filter)
        req.httpBody = try JSONSerialization.data(withJSONObject: values)
        let (data, resp) = try await URLSession.shared.data(for: req)
        try Self.check(resp, data)
    }

    func delete(_ table: String, _ filter: [URLQueryItem]) async throws {
        let req = try await authed("rest/v1/\(table)", method: "DELETE", query: filter)
        let (data, resp) = try await URLSession.shared.data(for: req)
        try Self.check(resp, data)
    }

    func rpc<T: Decodable>(_ fn: String, _ args: [String: Any]) async throws -> T {
        var req = try await authed("rest/v1/rpc/\(fn)", method: "POST")
        req.httpBody = try JSONSerialization.data(withJSONObject: args)
        let (data, resp) = try await URLSession.shared.data(for: req)
        try Self.check(resp, data)
        return try JSONDecoder().decode(T.self, from: data)
    }

    // MARK: Storage

    func upload(bucket: String, path: String, data: Data, contentType: String) async throws {
        var req = try await authed("storage/v1/object/\(bucket)/\(path)", method: "POST")
        req.setValue(contentType, forHTTPHeaderField: "Content-Type")
        let (d, r) = try await URLSession.shared.upload(for: req, from: data)
        try Self.check(r, d)
    }

    func remove(bucket: String, paths: [String]) async throws {
        var req = try await authed("storage/v1/object/\(bucket)", method: "DELETE")
        req.httpBody = try JSONSerialization.data(withJSONObject: ["prefixes": paths])
        let (d, r) = try await URLSession.shared.data(for: req)
        try Self.check(r, d)
    }

    // MARK: Edge functions

    func invoke(_ name: String, body: [String: Any], timeout: TimeInterval = 120) async throws -> (Data, HTTPURLResponse) {
        var req = try await authed("functions/v1/\(name)", method: "POST")
        req.timeoutInterval = timeout
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, resp) = try await URLSession.shared.data(for: req)
        return (data, resp as! HTTPURLResponse)
    }

    func stream(_ name: String, body: Data, timeout: TimeInterval = 160) async throws -> URLSession.AsyncBytes {
        var req = try await authed("functions/v1/\(name)", method: "POST")
        req.timeoutInterval = timeout
        req.httpBody = body
        let (bytes, resp) = try await URLSession.shared.bytes(for: req)
        if let http = resp as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
            var data = Data()
            for try await b in bytes { data.append(b) }
            try Self.check(resp, data)
        }
        return bytes
    }
}

// MARK: - Keychain

enum Keychain {
    static func write(_ key: String, _ data: Data) {
        delete(key)
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrAccount as String: key,
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock,
        ]
        SecItemAdd(q as CFDictionary, nil)
    }

    static func read(_ key: String) -> Data? {
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrAccount as String: key,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var out: AnyObject?
        return SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess ? out as? Data : nil
    }

    static func delete(_ key: String) {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: key]
        SecItemDelete(q as CFDictionary)
    }
}
