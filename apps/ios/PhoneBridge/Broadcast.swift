import ReplayKit
import SwiftUI
import UIKit

/// A Neo button that opens the system broadcast sheet with PhoneBridge preselected. iOS only starts a broadcast from
/// `RPSystemBroadcastPickerView`, so this keeps one (invisible) in the hierarchy and forwards the tap to it.
struct BroadcastButton<S: ButtonStyle>: View {
    let title: String
    let style: S
    @State private var launcher = BroadcastLauncher()

    var body: some View {
        Button(title) { Haptics.primary(); launcher.start() }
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

@MainActor enum SystemSettings {
    /// iOS lets an app open only its own Settings page; the step's text says the exact path from there.
    static func open() {
        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
    }
}
