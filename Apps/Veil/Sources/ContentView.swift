import SwiftUI
import InfinitumKit
import WebKit

struct ContentView: View {
    @StateObject private var model: AppModel
    
    init() {
        _model = StateObject(wrappedValue: AppModel(product: ProductConfig.bundled()))
    }

    var body: some View {
        if let session = model.session {
            NavigationView {
                WebView(url: URL(string: "https://veil.infinitumcorporation.ai")!)
                    .toolbar {
                        ToolbarItem(placement: .navigationBarTrailing) {
                            NavigationLink(destination: SettingsView(model: model)) {
                                Image(systemName: "gear")
                            }
                        }
                    }
            }
        } else {
            VStack {
                Image(systemName: "eye.slash")
                    .resizable()
                    .frame(width: 50, height: 50)
                    .foregroundColor(.purple)
                Text("VEIL")
                    .font(.largeTitle)
                Text("Privacy Browser")
                    .font(.subheadline)

                Button("Sign in with Cumulus ID") {
                    model.signIn(create: false)
                }
                .padding()
                .background(Color.purple)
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

struct WebView: UIViewRepresentable {
    let url: URL
    func makeUIView(context: Context) -> WKWebView { WKWebView() }
    func updateUIView(_ uiView: WKWebView, context: Context) { uiView.load(URLRequest(url: url)) }
}
