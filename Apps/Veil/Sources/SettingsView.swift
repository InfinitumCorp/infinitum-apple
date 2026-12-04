import SwiftUI
import InfinitumKit

struct SettingsView: View {
    @ObservedObject var model: AppModel
    @State private var confirmDelete = false

    var body: some View {
        Form {
            Section {
                Button("Sign out", role: .destructive) {
                    model.signOut()
                }
            }
            if let deletion = model.product.accountDeletionAPI {
                Section {
                    Button("Delete Account…", role: .destructive) {
                        confirmDelete = true
                    }
                }
            }
        }
        .navigationTitle("Settings")
        .alert("Delete your account?", isPresented: $confirmDelete) {
            Button("Delete Account", role: .destructive) { Task { await model.deleteAccount() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This deletes your Cumulus ID account. It cannot be undone.")
        }
    }
}
