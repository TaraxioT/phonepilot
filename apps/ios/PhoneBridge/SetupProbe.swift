import PhoneBridgeKit
import SwiftUI
import UIKit

/// Watches what iOS lets an app see about setup, so the checklist ticks itself:
/// - AssistiveTouch: `UIAccessibility.isAssistiveTouchRunning` (+ its change notification).
/// - Clicker: not here. iOS doesn't show HID devices to apps, so "Clicker connected" comes from `/app/status` only.
/// - Screen sharing: the broadcast extension's heartbeat in App Group defaults (`BroadcastStats`, sampled every 5 s).
@Observable @MainActor
final class SetupProbe {
    enum Sharing: Equatable { case off, starting, live, error(String) }

    private(set) var assistiveTouch = UIAccessibility.isAssistiveTouchRunning
    private(set) var stats: BroadcastStats?
    private(set) var sharing: Sharing = .off

    /// Set by the user: iOS doesn't always report AssistiveTouch to apps (isAssistiveTouchRunning can stay false).
    var assistiveConfirmed: Bool {
        get { access(keyPath: \.assistiveConfirmed); return defaults.bool(forKey: Self.assistiveKey) }
        set { withMutation(keyPath: \.assistiveConfirmed) { defaults.set(newValue, forKey: Self.assistiveKey) } }
    }

    var assistiveReady: Bool { assistiveTouch || assistiveConfirmed }

    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private var loop: Task<Void, Never>?
    @ObservationIgnored private var observer: NSObjectProtocol?
    static let assistiveKey = "setup.assistiveConfirmed"

    init(defaults: UserDefaults) {
        self.defaults = defaults
        observer = NotificationCenter.default.addObserver(forName: UIAccessibility.assistiveTouchStatusDidChangeNotification,
                                                          object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.assistiveTouch = UIAccessibility.isAssistiveTouchRunning }
        }
    }

    /// Poll while the app is in the foreground.
    func start() {
        guard loop == nil else { return }
        loop = Task { [weak self] in
            while !Task.isCancelled {
                self?.refresh()
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }

    func stop() {
        loop?.cancel()
        loop = nil
    }

    func refresh() {
        assistiveTouch = UIAccessibility.isAssistiveTouchRunning
        let s = BroadcastStats.load(from: defaults)
        if s != stats { stats = s }
        let next = Self.sharing(from: s)
        if next != sharing { sharing = next }
    }

    static func sharing(from s: BroadcastStats?, now: Date = Date()) -> Sharing {
        // The extension writes at least every 5 s while it runs; a stale record means it ended without saying so.
        guard let s, s.state != "stopped", now.timeIntervalSince(s.updatedAt) < 15 else { return .off }
        if s.connected { return .live }
        if let err = s.lastError, s.state.hasPrefix("retrying") { return .error(err) }
        return .starting
    }
}
