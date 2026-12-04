import SwiftUI
import InfinitumKit

struct SettingsView: View {
    @ObservedObject var model: AppModel
    @Environment(\.presentationMode) var presentationMode

    var body: some View {
        Form {
            Section(header: Text("Account")) {
                if let email = model.session?.email {
                    HStack {
                        Text("Cumulus ID")
                        Spacer()
                        Text(email)
                            .foregroundColor(.secondary)
                    }
                }

                Button("Sign Out") {
                    model.signOut()
                    presentationMode.wrappedValue.dismiss()
                }
                .foregroundColor(.red)

                Button("Delete Account") {
                    Task {
                        await model.deleteAccount()
                        presentationMode.wrappedValue.dismiss()
                    }
                }
                .foregroundColor(.red)
            }

            Section(header: Text("About")) {
                HStack {
                    Text("Product")
                    Spacer()
                    Text("{GNOSIS} Exposure Intelligence")
                        .foregroundColor(.secondary)
                }
                HStack {
                    Text("Version")
                    Spacer()
                    Text("1.0.0")
                        .foregroundColor(.secondary)
                }
            }
        }
        .navigationTitle("Settings")
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                Button("Done") {
                    presentationMode.wrappedValue.dismiss()
                }
            }
        }
    }
}
