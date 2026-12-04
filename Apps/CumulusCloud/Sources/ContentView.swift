import SwiftUI
import InfinitumKit

struct ContentView: View {
    @State private var session: CumulusSession?
    private let product = ProductConfig.bundled()
    private let cumulusID: CumulusID

    init() {
        cumulusID = CumulusID(product: ProductConfig.bundled())
    }

    var body: some View {
        VStack {
            if let session = session {
                Text("Signed in as \(session.displayName ?? "User")")
                Button("Sign out") {
                    self.session = nil
                }
            } else {
                Image(systemName: "cloud.fill")
                    .resizable()
                    .frame(width: 50, height: 50)
                    .foregroundColor(.blue)
                Text("Cumulus Cloud")
                    .font(.largeTitle)
                Button("Sign in with Cumulus ID") {
                    // TODO(William): Implement real auth flow
                    // For now, mock a session to test UI state change
                    self.session = CumulusSession(token: "mock-token", profileJSON: "{\"name\": \"User\"}", until: Date().addingTimeInterval(3600))
                }
                .padding()
                .background(Color.blue)
                .foregroundColor(.white)
                .cornerRadius(10)
            }
        }
    }
}
