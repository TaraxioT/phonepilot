import PhoneBridgeKit
import ReplayKit
import SwiftUI

struct StatusView: View {
    @Environment(AppModel.self) private var model
    @State private var confirmUnpair = false

    var body: some View {
        Form {
            if let p = model.pairing {
                Section("Rig") {
                    LabeledContent("Server", value: p.origin.host() ?? p.origin.absoluteString)
                    LabeledContent("Rig", value: p.rigId)
                }
            }
            Section {
                BroadcastPicker()
                    .frame(height: 44)
                TimelineView(.periodic(from: .now, by: 2)) { _ in
                    BroadcastStatsRows(stats: BroadcastStats.load(from: model.config.defaults))
                }
            } header: {
                Text("Screen sharing")
            } footer: {
                Text("Tap the button, choose PhoneBridge and Start Broadcast. The server asks for a screenshot only when it needs one.")
            }
            Section {
                NavigationLink("Setup checklist") { SetupChecklistView() }
            }
            Section {
                Button("Unpair", role: .destructive) { confirmUnpair = true }
            }
        }
        .navigationTitle("PhoneBridge")
        .confirmationDialog("Unpair this phone?", isPresented: $confirmUnpair) {
            Button("Unpair", role: .destructive) { model.unpair() }
        }
    }
}

/// `RPSystemBroadcastPickerView` preselecting our extension.
struct BroadcastPicker: UIViewRepresentable {
    static let extensionId = "com.scalexy.espauto.phonebridge.broadcast"

    func makeUIView(context: Context) -> RPSystemBroadcastPickerView {
        let v = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
        v.preferredExtension = Self.extensionId
        v.showsMicrophoneButton = false
        return v
    }

    func updateUIView(_ v: RPSystemBroadcastPickerView, context: Context) {}
}

struct BroadcastStatsRows: View {
    let stats: BroadcastStats?

    var body: some View {
        if let s = stats {
            LabeledContent("Extension", value: s.state)
            LabeledContent("Frames served", value: "\(s.framesServed)")
            if let at = s.lastFrameAt {
                LabeledContent("Last frame") { Text(at, style: .relative) }
                LabeledContent("Last encode / OCR", value: String(format: "%.0f / %.0f ms", s.lastEncodeMs, s.lastOcrMs))
            }
            LabeledContent("Memory (peak)", value: String(format: "%.1f MB (%.1f MB)", s.footprintMB, s.peakFootprintMB))
            if let avail = s.availableMB {
                LabeledContent("Headroom", value: String(format: "%.1f MB", avail))
            }
            if let err = s.lastError {
                Text(err).font(.caption).foregroundStyle(.red)
            }
        } else {
            Text("Not started yet").foregroundStyle(.secondary)
        }
    }
}
