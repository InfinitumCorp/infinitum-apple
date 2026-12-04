import SwiftUI
import InfinitumKit

struct SettingsView: View {
    @ObservedObject var model: AppModel
    @Environment(\.presentationMode) var presentationMode

    var body: some View {
        Form {
            Section(header: Text("Account")) {
                Button("Sign Out") {
                    model.signOut()
                    presentationMode.wrappedValue.dismiss()
                }
                .foregroundColor(.red)
                
                Button("Delete Account") {
                    model.deleteAccount()
                    presentationMode.wrappedValue.dismiss()
                }
                .foregroundColor(.red)
            }
        }
        .navigationTitle("Settings")
    }
}
