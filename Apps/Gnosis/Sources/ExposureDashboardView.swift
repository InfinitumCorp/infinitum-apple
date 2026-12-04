import SwiftUI
import InfinitumKit

public struct ExposureDashboardView: View {
    @ObservedObject var model: AppModel
    @State private var showingSettings = false

    public init(model: AppModel) {
        self.model = model
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                // Exposure Overview Card
                VStack(alignment: .leading, spacing: 12) {
                    HStack {
                        Image(systemName: "shield.trianglebadge.exclamationmark")
                            .font(.title)
                            .foregroundColor(.orange)
                        Text("Exposure Score")
                            .font(.headline)
                        Spacer()
                        Text("LOW RISK")
                            .font(.caption)
                            .fontWeight(.bold)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(Color.green.opacity(0.2))
                            .foregroundColor(.green)
                            .cornerRadius(6)
                    }

                    Text("92 / 100")
                        .font(.system(size: 36, weight: .bold, design: .rounded))
                        .foregroundColor(.primary)

                    Text("Your monitored identities show no active critical compromises.")
                        .font(.subheadline)
                        .foregroundColor(.secondary)
                }
                .padding()
                .background(Color.secondary.opacity(0.1))
                .cornerRadius(12)

                // Monitored Assets Section
                VStack(alignment: .leading, spacing: 12) {
                    Text("Monitored Identity Assets")
                        .font(.headline)

                    HStack {
                        Image(systemName: "envelope.fill")
                            .foregroundColor(.blue)
                        VStack(alignment: .leading) {
                            Text("Cumulus ID Email")
                                .font(.body)
                            if let email = model.session?.email {
                                Text(email)
                                    .font(.caption)
                                    .foregroundColor(.secondary)
                            }
                        }
                        Spacer()
                        Image(systemName: "checkmark.circle.fill")
                            .foregroundColor(.green)
                    }
                    .padding()
                    .background(Color.secondary.opacity(0.08))
                    .cornerRadius(10)

                    HStack {
                        Image(systemName: "key.fill")
                            .foregroundColor(.purple)
                        VStack(alignment: .leading) {
                            Text("Credential Leak Monitoring")
                                .font(.body)
                            Text("Active • 0 Breaches Found")
                                .font(.caption)
                                .foregroundColor(.secondary)
                        }
                        Spacer()
                        Image(systemName: "checkmark.circle.fill")
                            .foregroundColor(.green)
                    }
                    .padding()
                    .background(Color.secondary.opacity(0.08))
                    .cornerRadius(10)
                }

                // Recent Alerts & Feeds
                VStack(alignment: .leading, spacing: 12) {
                    Text("Exposure Intelligence Feed")
                        .font(.headline)

                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Text("System Audit")
                                .font(.subheadline)
                                .fontWeight(.semibold)
                            Spacer()
                            Text("Just now")
                                .font(.caption)
                                .foregroundColor(.secondary)
                        }
                        Text("Identity tokens verified against Cumulus ID mirror endpoints.")
                            .font(.caption)
                            .foregroundColor(.secondary)
                    }
                    .padding()
                    .background(Color.secondary.opacity(0.08))
                    .cornerRadius(10)
                }
            }
            .padding()
        }
        .navigationTitle("{GNOSIS}")
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                Button(action: { showingSettings = true }) {
                    Image(systemName: "gear")
                }
            }
        }
        .sheet(isPresented: $showingSettings) {
            NavigationView {
                SettingsView(model: model)
            }
        }
    }
}
