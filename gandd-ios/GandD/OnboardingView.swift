import SwiftUI

struct OnboardingView: View {
    @Environment(AppState.self) private var app
    @State private var name = ""
    @State private var university = ""
    @State private var year = "Year 1"
    @State private var countryCode = "234"
    @State private var phone = ""
    @State private var mode = "Simplified"
    @State private var saving = false
    @State private var error: String?

    private let years = ["Year 1", "Year 2", "Year 3", "Year 4", "Year 5", "Other"]
    private let countries = [("234", "🇳🇬 +234"), ("233", "🇬🇭 +233"), ("254", "🇰🇪 +254"),
                             ("27", "🇿🇦 +27"), ("256", "🇺🇬 +256"), ("255", "🇹🇿 +255"),
                             ("237", "🇨🇲 +237"), ("44", "🇬🇧 +44"), ("1", "🇺🇸 +1"), ("91", "🇮🇳 +91")]

    /// "0803 123 4567" with 234 -> "+2348031234567"; a number typed with its
    /// own "+" or "00" keeps that country code. Same rule as the website and
    /// the database check (user_profiles_phone_format).
    static func normalizePhone(_ code: String, _ typed: String) -> String? {
        let raw = typed.trimmingCharacters(in: .whitespaces)
        var digits: String
        if raw.hasPrefix("+") || raw.hasPrefix("00") {
            digits = String((raw.hasPrefix("00") ? String(raw.dropFirst(2)) : raw).filter(\.isNumber))
        } else {
            var local = Substring(raw.filter(\.isNumber))
            while local.first == "0" { local = local.dropFirst() }
            guard !local.isEmpty else { return nil }
            digits = code + local
        }
        return digits.range(of: #"^[1-9][0-9]{6,14}$"#, options: .regularExpression) != nil ? "+" + digits : nil
    }

    private var normalizedPhone: String? { Self.normalizePhone(countryCode, phone) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Your name", text: $name).textContentType(.name)
                    TextField("University", text: $university)
                    Picker("Year", selection: $year) { ForEach(years, id: \.self) { Text($0) } }
                } header: { Text("About you") }

                Section {
                    HStack(spacing: 10) {
                        Picker("Country code", selection: $countryCode) {
                            ForEach(countries, id: \.0) { Text($0.1).tag($0.0) }
                        }
                        .labelsHidden()
                        .fixedSize()
                        TextField("0803 123 4567", text: $phone)
                            .keyboardType(.phonePad)
                            .textContentType(.telephoneNumber)
                    }
                } header: {
                    Text("Your WhatsApp number")
                } footer: {
                    if !phone.isEmpty && normalizedPhone == nil {
                        Text("That doesn't look like a full phone number yet.").foregroundStyle(.red)
                    } else {
                        Text("G&D sends study tips and updates on WhatsApp. You can stop them anytime in Settings.")
                    }
                }

                Section {
                    Picker("Answers", selection: $mode) {
                        Text("Simplified").tag("Simplified")
                        Text("Detailed").tag("Detailed")
                    }
                    .pickerStyle(.inline)
                    .labelsHidden()
                } header: {
                    Text("How should G&D explain things?")
                } footer: {
                    Text(mode == "Simplified"
                         ? "Plain English, real-world analogies, short answers."
                         : "Deeper reasoning, key details, examples and exam points.")
                }

                if let error { Section { Text(error).foregroundStyle(.red) } }

                Section {
                    Button { Task { await finish() } } label: {
                        if saving { ProgressView() } else { Text("Start studying").frame(maxWidth: .infinity) }
                    }
                    .disabled(saving || name.trimmingCharacters(in: .whitespaces).isEmpty || normalizedPhone == nil)
                }
            }
            .navigationTitle("Welcome to G&D")
            .scrollContentBackground(.hidden)
            .background(Theme.black)
        }
        .onAppear { if name.isEmpty { name = app.profile.name ?? "" } }
    }

    private func finish() async {
        guard let uid = app.userId else { return }
        guard normalizedPhone != nil else {
            error = "Please enter your WhatsApp number."
            return
        }
        saving = true; error = nil
        defer { saving = false }
        do {
            try await Supabase.shared.insert("user_profiles", [
                "id": uid, "name": name, "university": university, "year": year,
                "preferred_mode": mode, "onboarded": true,
                "phone": normalizedPhone ?? "", "whatsapp_updates": true,
                "phone_updated_at": ISO8601DateFormatter().string(from: Date()),
            ], upsert: true)
            await app.loadProfile()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
