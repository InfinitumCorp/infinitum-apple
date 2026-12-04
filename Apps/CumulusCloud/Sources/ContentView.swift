import SwiftUI
import InfinitumKit

struct ContentView: View {
    var body: some View {
        VStack {
            Image(systemName: "cloud.fill")
                .resizable()
                .frame(width: 50, height: 50)
                .foregroundColor(.blue)
            Text("Cumulus Cloud")
                .font(.largeTitle)
            Button("Sign in with Cumulus ID") {
                // TODO(William): Implement Auth
            }
            .padding()
            .background(Color.blue)
            .foregroundColor(.white)
            .cornerRadius(10)
        }
    }
}
