import SwiftUI
import InfinitumKit

struct SettingsView: View {
    @ObservedObject var model: AppModel

    var body: some View {
        Form {
            Section(header: Text("Account")) {
                if let session = model.session {
                    Text("Signed in as: \(session.email)")
                    Button("Sign out", role: .destructive) {
                        model.signOut()
                    }
                    Button("Delete account", role: .destructive) {
                        Task { await model.deleteAccount() }
                    }
                } else {
                    Text("Not signed in")
                }
            }
        }
        .navigationTitle("Settings")
    }
}
