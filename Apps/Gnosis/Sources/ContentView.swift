import SwiftUI
import InfinitumKit

struct ContentView: View {
    @StateObject private var model: AppModel

    init() {
        _model = StateObject(wrappedValue: AppModel(product: ProductConfig.bundled()))
    }

    var body: some View {
        if model.session != nil {
            NavigationView {
                ExposureDashboardView(model: model)
            }
        } else {
            VStack(spacing: 24) {
                Spacer()

                Image(systemName: "eye.trianglebadge.exclamationmark")
                    .resizable()
                    .aspectRatio(contentMode: .fit)
                    .frame(width: 72, height: 72)
                    .foregroundColor(.indigo)

                VStack(spacing: 8) {
                    Text("{GNOSIS}")
                        .font(.system(size: 32, weight: .bold, design: .monospaced))

                    Text("Exposure Intelligence Dashboard")
                        .font(.subheadline)
                        .foregroundColor(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal)
                }

                Spacer()

                VStack(spacing: 12) {
                    Button(action: { model.signIn(create: false) }) {
                        HStack {
                            Spacer()
                            Text("Sign in with Cumulus ID")
                                .fontWeight(.semibold)
                            Spacer()
                        }
                        .padding()
                        .background(Color.indigo)
                        .foregroundColor(.white)
                        .cornerRadius(12)
                    }

                    Button(action: { model.signIn(create: true) }) {
                        Text("Create a Cumulus ID")
                            .font(.subheadline)
                            .foregroundColor(.indigo)
                    }
                }
                .padding(.horizontal, 24)

                if let note = model.note {
                    Text(note)
                        .font(.caption)
                        .foregroundColor(.red)
                        .padding(.top, 4)
                }

                Spacer().frame(height: 32)
            }
            .onOpenURL { url in model.handleCallback(url) }
        }
    }
}
