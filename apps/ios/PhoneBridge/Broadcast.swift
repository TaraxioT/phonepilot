import ReplayKit
import SwiftUI
import UIKit

/// A Neo button that opens the system broadcast sheet with PhoneBridge preselected. iOS only starts a broadcast from
/// `RPSystemBroadcastPickerView`, so the app keeps one (invisible) in the hierarchy (`RootView`) and forwards the tap to
/// it. The same sheet stops a running broadcast, so "Stop sharing" is this button too.
struct BroadcastButton<Label: View, S: ButtonStyle>: View {
    @Environment(AppModel.self) private var model
    let style: S
    @ViewBuilder let label: () -> Label

    var body: some View {
        Button { Haptics.primary(); model.broadcast.start() } label: { label() }
            .buttonStyle(style)
    }
}

extension BroadcastButton where Label == Text {
    init(title: String, style: S) {
        self.init(style: style) { Text(title) }
    }
}

@MainActor
final class BroadcastLauncher {
    /// The broadcast extension's bundle id: the app's own + `.broadcast` (project.yml, `$(PP_BUNDLE_PREFIX)`).
    static let extensionId = (Bundle.main.bundleIdentifier ?? "dev.phonepilot.example.phonebridge") + ".broadcast"

    let picker: RPSystemBroadcastPickerView = {
        let v = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
        v.preferredExtension = BroadcastLauncher.extensionId
        v.showsMicrophoneButton = false
        return v
    }()

    enum Press: Equatable {
        /// The picker's button sent its action: iOS's sheet is on its way.
        case delivered
        /// The picker isn't in a window of the scene in front (yet).
        case noWindow
        /// Something else is already presented over the app (a sheet, an alert).
        case covered
        /// The picker has no UIButton inside any more (an iOS change): only a person's tap on our button is left.
        case noButton
    }

    /// Presses the picker's inner button, as a person's tap on our own button does.
    @discardableResult
    func start() -> Press {
        func button(in view: UIView) -> UIButton? {
            if let b = view as? UIButton { return b }
            for sub in view.subviews { if let b = button(in: sub) { return b } }
            return nil
        }
        guard let b = button(in: picker) else { return .noButton }
        b.sendActions(for: .touchUpInside)
        return .delivered
    }

    /// Whether the picker can present now: hosted in a window of the scene in front, with nothing presented over the app.
    var readiness: Press? {
        guard let window = picker.window, window.windowScene?.activationState == .foregroundActive else { return .noWindow }
        if let presented = window.rootViewController?.presentedViewController, !presented.isBeingDismissed { return .covered }
        return nil
    }

    /// The automatic press (`SharePrompter`): waits until the window can present (up to `wait`), then presses.
    func startWhenReady(wait: Duration = .seconds(2)) async -> Press {
        let clock = ContinuousClock()
        let deadline = clock.now + wait
        var last: Press = .noWindow
        while true {
            if let blocked = readiness { last = blocked } else { return start() }
            // Something presented over the app won't go away by itself.
            if last == .covered || clock.now >= deadline || Task.isCancelled { return last }
            try? await Task.sleep(for: .milliseconds(50))
        }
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
