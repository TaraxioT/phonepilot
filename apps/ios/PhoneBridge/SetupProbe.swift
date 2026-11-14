@preconcurrency import CoreBluetooth
import PhoneBridgeKit
import SwiftUI
import UIKit

/// Watches what iOS lets an app see about setup, so the checklist ticks itself:
/// - AssistiveTouch: `UIAccessibility.isAssistiveTouchRunning` (+ its change notification).
/// - Board: a system-connected BLE peripheral with the HID service named `PhoneBridge-…` (needs the Bluetooth permission;
///   the user can also confirm by hand if that is denied).
/// - Screen sharing: the broadcast extension's heartbeat in App Group defaults (`BroadcastStats`, sampled every 5 s).
@Observable @MainActor
final class SetupProbe {
    enum Sharing: Equatable { case off, starting, live, error(String) }

    private(set) var assistiveTouch = UIAccessibility.isAssistiveTouchRunning
    private(set) var boardName: String?
    private(set) var bluetooth: CBManagerState = .unknown
    private(set) var stats: BroadcastStats?
    private(set) var sharing: Sharing = .off

    /// Set by the user when Bluetooth detection isn't available.
    var boardConfirmed: Bool {
        get { access(keyPath: \.boardConfirmed); return defaults.bool(forKey: Self.boardKey) }
        set { withMutation(keyPath: \.boardConfirmed) { defaults.set(newValue, forKey: Self.boardKey) } }
    }

    var boardReady: Bool { boardName != nil || boardConfirmed }

    /// Set by the user: iOS doesn't always report AssistiveTouch to apps (isAssistiveTouchRunning can stay false).
    var assistiveConfirmed: Bool {
        get { access(keyPath: \.assistiveConfirmed); return defaults.bool(forKey: Self.assistiveKey) }
        set { withMutation(keyPath: \.assistiveConfirmed) { defaults.set(newValue, forKey: Self.assistiveKey) } }
    }

    var assistiveReady: Bool { assistiveTouch || assistiveConfirmed }

    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private var ble: BoardScanner?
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

    /// Starts Bluetooth detection (asks for the Bluetooth permission the first time). Called when the checklist
    /// reaches the board step, so the system prompt shows in context.
    func watchBoard() {
        guard ble == nil else { return }
        ble = BoardScanner { [weak self] state, name in
            self?.bluetooth = state
            if self?.boardName != name { self?.boardName = name }
        }
    }

    func refresh() {
        assistiveTouch = UIAccessibility.isAssistiveTouchRunning
        ble?.poll()
        let s = BroadcastStats.load(from: defaults)
        if s != stats { stats = s }
        let next = Self.sharing(from: s)
        if next != sharing { sharing = next }
    }

    func resetBoard() {
        boardConfirmed = false
        assistiveConfirmed = false
    }

    static func sharing(from s: BroadcastStats?, now: Date = Date()) -> Sharing {
        // The extension writes at least every 5 s while it runs; a stale record means it ended without saying so.
        guard let s, s.state != "stopped", now.timeIntervalSince(s.updatedAt) < 15 else { return .off }
        if s.connected { return .live }
        if let err = s.lastError, s.state.hasPrefix("retrying") { return .error(err) }
        return .starting
    }
}

/// `retrieveConnectedPeripherals` finds HID devices the system is connected to, without scanning or connecting.
@MainActor
private final class BoardScanner: NSObject, CBCentralManagerDelegate {
    private static let services = [CBUUID(string: "1812")]  // HID over GATT
    private var central: CBCentralManager!
    private let onChange: @MainActor (CBManagerState, String?) -> Void

    init(onChange: @escaping @MainActor (CBManagerState, String?) -> Void) {
        self.onChange = onChange
        super.init()
        central = CBCentralManager(delegate: self, queue: .main, options: [CBCentralManagerOptionShowPowerAlertKey: false])
    }

    func poll() {
        guard central.state == .poweredOn else { onChange(central.state, nil); return }
        let board = central.retrieveConnectedPeripherals(withServices: Self.services)
            .first { $0.name?.hasPrefix("PhoneBridge-") ?? false }
        onChange(central.state, board?.name)
    }

    nonisolated func centralManagerDidUpdateState(_ central: CBCentralManager) {
        MainActor.assumeIsolated { poll() }
    }
}
