import PhoneBridgeKit
import ReplayKit
import SwiftUI
import UIKit

/// Home once setup is done: "Ready" when screen sharing is live, otherwise the lamp that is off with its one-tap fix.
struct StatusView: View {
    @Environment(AppModel.self) private var model
    @State private var confirmUnpair = false

    var body: some View {
        let probe = model.probe
        ScrollView {
            VStack(alignment: .leading, spacing: Space.l) {
                hero(probe)
                Card(label: "Status") {
                    VStack(spacing: 0) {
                        sharingRow(probe)
                        InkRule()
                        boardRow(model.board)
                        InkRule()
                        StatusRow(state: probe.assistiveReady ? .ok : .warn, label: "AssistiveTouch",
                                  value: probe.assistiveTouch ? "On" : probe.assistiveConfirmed ? "On (confirmed by you)" : "Off: the pointer won't move")
                    }
                }
                if let p = model.pairing {
                    Card(label: "Rig") {
                        detail("Server", p.origin.host() ?? p.origin.absoluteString)
                        detail("Rig", p.rigId)
                    }
                }
                Card(label: "Screen sharing") {
                    BroadcastStatsRows(stats: probe.stats)
                }
                VStack(spacing: Space.s) {
                    NavigationLink { SetupChecklistView(revisiting: true).boardScreen() } label: { Text("Setup checklist") }
                        .buttonStyle(.secondary)
                    Button("Unpair") { confirmUnpair = true }
                        .buttonStyle(.destructive)
                }
            }
            .padding(Space.screen)
        }
        .toolbar(.hidden, for: .navigationBar)
        .confirmationDialog("Unpair this phone?", isPresented: $confirmUnpair, titleVisibility: .visible) {
            Button("Unpair", role: .destructive) { model.unpair() }
        } message: {
            Text("esp-auto stops receiving this phone's screen until you pair it again.")
        }
    }

    @ViewBuilder private func hero(_ probe: SetupProbe) -> some View {
        let ready = probe.sharing == .live && model.boardReady && probe.assistiveReady
        // Straight on the board: the lamp, one loud word, one line, and the fix when sharing is off.
        VStack(alignment: .leading, spacing: Space.s) {
            Lamp(state: ready ? .ok : (probe.sharing == .starting ? .working : .warn), label: "PhoneBridge",
                 value: ready ? "online" : "needs attention")
            Text(ready ? "Ready" : "Not sharing").type(.display).foregroundStyle(.onBoard)
            Text(ready ? "Give it tasks on the website." : "Fix the lamp below and the website sees this phone again.")
                .type(.body).foregroundStyle(.onBoard2)
                .fixedSize(horizontal: false, vertical: true)
            if probe.sharing == .off {
                BroadcastButton(title: "Start screen sharing", style: .primary).padding(.top, Space.xs)
            }
        }
        .padding(.top, Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .animation(Motion.base, value: ready)
    }

    @ViewBuilder private func sharingRow(_ probe: SetupProbe) -> some View {
        switch probe.sharing {
        case .live:
            StatusRow(state: .ok, label: "Screen sharing", value: "Live")
        case .starting:
            StatusRow(state: .working, label: "Screen sharing", value: "Connecting…")
        case .error(let e):
            StatusRow(state: .danger, label: "Screen sharing", value: e) { BroadcastButton(title: "Fix", style: .inlineFix) }
        case .off:
            StatusRow(state: .off, label: "Screen sharing", value: "Off")  // the hero carries the Start button
        }
    }

    /// From the server's view of the board (`GET /app/status`), with the one-tap move when it's on another phone.
    @ViewBuilder private func boardRow(_ board: BoardStatus) -> some View {
        if board.switching {
            StatusRow(state: .working, label: "Board", value: "Switching… the board restarts as a mouse")
        } else if let link = board.link {
            if link.connected {
                StatusRow(state: .ok, label: "Board", value: "Connected as a mouse")
            } else if !link.holdsBoard {
                let other = "On \(link.otherPhoneName ?? "another phone")"
                StatusRow(state: .off, label: "Board",
                          value: link.busy ? "\(other) · a task is running" : board.switchError.map { "\(other) · \($0)" } ?? other) {
                    Button("Use it here") { board.useBoard() }.buttonStyle(.inlineFix).disabled(link.busy)
                }
            } else if !link.boardOnline {
                StatusRow(state: .warn, label: "Board", value: "Offline: check its power and Wi-Fi")
            } else {
                StatusRow(state: .warn, label: "Board", value: "Not connected: Settings → Bluetooth → the board ending in -A")
            }
        } else {
            StatusRow(state: model.probe.boardConfirmed ? .ok : .off, label: "Board",
                      value: board.error.map { "Can't check: \($0)" } ?? "Checking…")
        }
    }

    private func detail(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label).type(.small).foregroundStyle(.ink2)
            Spacer()
            Text(value).type(.mono).foregroundStyle(.ink).textSelection(.enabled)
        }
        .frame(minHeight: 32)
    }
}

// MARK: - Starting the broadcast

/// A Board-styled button that opens the system broadcast sheet with PhoneBridge preselected. iOS only starts a
/// broadcast from `RPSystemBroadcastPickerView`, so this keeps one (invisible) in the hierarchy and forwards the tap to it.
struct BroadcastButton<S: ButtonStyle>: View {
    let title: String
    let style: S
    @State private var launcher = BroadcastLauncher()

    var body: some View {
        Button(title) { launcher.start() }
            .buttonStyle(style)
            .background(BroadcastPicker(launcher: launcher).frame(width: 1, height: 1).opacity(0.02).allowsHitTesting(false))
    }
}

@MainActor
final class BroadcastLauncher {
    static let extensionId = "com.scalexy.espauto.phonebridge.broadcast"

    let picker: RPSystemBroadcastPickerView = {
        let v = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
        v.preferredExtension = BroadcastLauncher.extensionId
        v.showsMicrophoneButton = false
        return v
    }()

    func start() {
        func button(in view: UIView) -> UIButton? {
            if let b = view as? UIButton { return b }
            for sub in view.subviews { if let b = button(in: sub) { return b } }
            return nil
        }
        button(in: picker)?.sendActions(for: .touchUpInside)
    }
}

/// Hosts the launcher's `RPSystemBroadcastPickerView`.
struct BroadcastPicker: UIViewRepresentable {
    let launcher: BroadcastLauncher

    func makeUIView(context: Context) -> RPSystemBroadcastPickerView { launcher.picker }
    func updateUIView(_ v: RPSystemBroadcastPickerView, context: Context) {}
}

struct BroadcastStatsRows: View {
    let stats: BroadcastStats?

    var body: some View {
        VStack(alignment: .leading, spacing: Space.xs) {
            if let s = stats {
                row("Extension", s.state)
                row("Frames served", "\(s.framesServed)")
                if let at = s.lastFrameAt {
                    HStack {
                        Text("Last frame").type(.small).foregroundStyle(.ink2)
                        Spacer()
                        Text(at, style: .relative).type(.mono).foregroundStyle(.ink)
                    }
                    row("Encode / OCR", String(format: "%.0f / %.0f ms", s.lastEncodeMs, s.lastOcrMs))
                }
                row("Memory (peak)", String(format: "%.1f MB (%.1f MB)", s.footprintMB, s.peakFootprintMB))
                if let avail = s.availableMB {
                    row("Headroom", String(format: "%.1f MB", avail))
                }
                if let err = s.lastError {
                    HStack(alignment: .top, spacing: Space.xs) {
                        Pad(state: .danger, size: 16)
                        Text(err).type(.small).foregroundStyle(.ink).fixedSize(horizontal: false, vertical: true)
                    }
                }
            } else {
                Text("Not started yet").type(.small).foregroundStyle(.ink2)
            }
        }
    }

    private func row(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label).type(.small).foregroundStyle(.ink2)
            Spacer()
            Text(value).type(.mono).foregroundStyle(.ink)
        }
    }
}
