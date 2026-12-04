import SwiftUI
import InfinitumKit

struct ContentView: View {
    @StateObject private var model: AppModel
    @StateObject private var controller = WebController()

    init() {
        _model = StateObject(wrappedValue: AppModel(product: ProductConfig.bundled()))
    }

    var body: some View {
        if let session = model.session {
            NavigationView {
                ZStack(alignment: .top) {
                    ProductWebView(model: model, session: session, controller: controller)

                    if let error = controller.loadError {
                        Text(error).padding().background(Color.red.opacity(0.8)).foregroundColor(.white).cornerRadius(10).padding(.top)
                    }
                }
                .toolbar {
                    ToolbarItem(placement: .navigationBarTrailing) {
                        NavigationLink(destination: Text("Settings Placeholder")) {
                            Image(systemName: "gear")
                        }
                    }
                }
            }
        } else {
            VStack {
                Image(systemName: "bubble.left.and.bubble.right")
                    .resizable()
                    .frame(width: 50, height: 50)
                    .foregroundColor(.blue)
                Text("FabriC++")
                    .font(.largeTitle)
                Text("Secure Messaging")
                    .font(.subheadline)

                Button("Sign in with Cumulus ID") {
                    model.signIn(create: false)
                }
                .padding()
                .background(Color.blue)
                .foregroundColor(.white)
                .cornerRadius(10)

                Button("Create a Cumulus ID") {
                    model.signIn(create: true)
                }
                .padding()

                if let note = model.note {
                    Text(note).foregroundColor(.red).padding()
                }
            }
            .onOpenURL { url in model.handleCallback(url) }
        }
    }
}
