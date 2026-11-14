import PhoneBridgeKit
import SwiftUI
import UIKit

/// Watches what iOS lets an app see about setup, so the checklist ticks itself:
/// - AssistiveTouch: `UIAccessibility.isAssistiveTouchRunning` (+ its change notification).
/// - Board: not here. iOS doesn't show HID devices to apps (`retrieveConnectedPeripherals` never returns the board), so
///   `BoardStatus` asks the server instead; this only keeps the user's manual "It's connected" as a fallback.
/// - Screen sharing: the broadcast extension's heartbeat in App Group defaults (`BroadcastStats`, sampled every 5 s).
@Observable @MainActor
final class SetupProbe {
    enum Sharing: Equatable { case off, starting, live, error(String) }

    private(set) var assistiveTouch = UIAccessibility.isAssistiveTouchRunning
    private(set) var stats: BroadcastStats?
    private(set) var sharing: Sharing = .off

    /// Set by the user when the server can't tell (fallback only; `BoardStatus.connected` ticks the step by itself).
    var boardConfirmed: Bool {
        get { access(keyPath: \.boardConfirmed); return defaults.bool(forKey: Self.boardKey) }
        set { withMutation(keyPath: \.boardConfirmed) { defaults.set(newValue, forKey: Self.boardKey) } }
    }

    /// Set by the user: iOS doesn't always report AssistiveTouch to apps (isAssistiveTouchRunning can stay false).
    var assistiveConfirmed: Bool {
        get { access(keyPath: \.assistiveConfirmed); return defaults.bool(forKey: Self.assistiveKey) }
        set { withMutation(keyPath: \.assistiveConfirmed) { defaults.set(newValue, forKey: Self.assistiveKey) } }
    }

    var assistiveReady: Bool { assistiveTouch || assistiveConfirmed }

    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private var loop: Task<Void, Never>?
    @ObservationIgnored private var observer: NSObjectProtocol?
    static let boardKey = "setup.boardConfirmed"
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

    /// A new rig means a new board. AssistiveTouch is a setting of this phone, so its confirmation stays.
    func resetBoard() {
        boardConfirmed = false
    }

    static func sharing(from s: BroadcastStats?, now: Date = Date()) -> Sharing {
        // The extension writes at least every 5 s while it runs; a stale record means it ended without saying so.
        guard let s, s.state != "stopped", now.timeIntervalSince(s.updatedAt) < 15 else { return .off }
        if s.connected { return .live }
        if let err = s.lastError, s.state.hasPrefix("retrying") { return .error(err) }
        return .starting
    }
}
