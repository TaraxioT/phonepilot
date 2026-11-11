import SwiftUI
import UIKit

/// Things the phone needs before the agent can drive it. Only AssistiveTouch can be detected; the rest are ticked by hand.
struct SetupChecklistView: View {
    @State private var assistiveTouch = UIAccessibility.isAssistiveTouchRunning
    @AppStorage("checklist.bluetoothPaired") private var bluetoothPaired = false
    @AppStorage("checklist.broadcastStarted") private var broadcastStarted = false

    var body: some View {
        List {
            Section {
                row("AssistiveTouch is on", done: assistiveTouch,
                    detail: "Settings → Accessibility → Touch → AssistiveTouch. The bridge's pointer only works with it on.")
                Toggle(isOn: $bluetoothPaired) {
                    VStack(alignment: .leading) {
                        Text("Bluetooth paired to PhoneBridge-…")
                        Text("Settings → Bluetooth → PhoneBridge-XXXX-A (or -R).").font(.caption).foregroundStyle(.secondary)
                    }
                }
                Toggle(isOn: $broadcastStarted) {
                    VStack(alignment: .leading) {
                        Text("Screen broadcast started")
                        Text("Use the broadcast button on the main screen and pick PhoneBridge.").font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
        }
        .navigationTitle("Setup checklist")
        .onReceive(NotificationCenter.default.publisher(for: UIAccessibility.assistiveTouchStatusDidChangeNotification)) { _ in
            assistiveTouch = UIAccessibility.isAssistiveTouchRunning
        }
    }

    private func row(_ title: String, done: Bool, detail: String) -> some View {
        HStack(alignment: .top) {
            Image(systemName: done ? "checkmark.circle.fill" : "circle")
                .foregroundStyle(done ? .green : .secondary)
            VStack(alignment: .leading) {
                Text(title)
                Text(detail).font(.caption).foregroundStyle(.secondary)
            }
        }
    }
}
