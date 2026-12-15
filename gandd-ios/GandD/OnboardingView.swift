import SwiftUI

struct OnboardingView: View {
    @Environment(AppState.self) private var app
    @State private var name = ""
    @State private var university = ""
    @State private var year = "Year 1"
    @State private var examFormat = "MCQ"
    @State private var mode = "Simplified"
    @State private var saving = false
    @State private var error: String?

    private let years = ["Year 1", "Year 2", "Year 3", "Year 4", "Year 5", "Other"]
    private let exams = [("MCQ", "Quiz"), ("SAQ", "Short answer"), ("OSCE", "Practical"), ("Viva", "Oral")]

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Your name", text: $name).textContentType(.name)
                    TextField("University", text: $university)
                    Picker("Year", selection: $year) { ForEach(years, id: \.self) { Text($0) } }
                } header: { Text("About you") }

                Section {
                    Picker("Exam style", selection: $examFormat) {
                        ForEach(exams, id: \.0) { Text($0.1).tag($0.0) }
                    }
                } header: { Text("Your exams") }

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
                    .disabled(saving || name.trimmingCharacters(in: .whitespaces).isEmpty)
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
        saving = true; error = nil
        defer { saving = false }
        do {
            try await Supabase.shared.insert("user_profiles", [
                "id": uid, "name": name, "university": university, "year": year,
                "exam_format": examFormat, "preferred_mode": mode, "onboarded": true,
            ], upsert: true)
            await app.loadProfile()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
