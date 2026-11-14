import Foundation

// Attach Clicker on iPhone (decisions §4.2–4.4, brief "Attach Clicker"). The flow is written against small protocols so
// every path runs in tests with fakes: the server (/app/*), the system accessory picker (AccessorySetupKit), the setup
// link to a picked Clicker (CoreBluetooth), the person (Wi-Fi password, the test-tap target), and a clock.
//
// Two ways to do the Bluetooth part:
// - AccessorySetupKit (iOS ≥ 18.4 and a Clicker with fw ≥ 0.3.0, or no Clicker known yet): the system sheet finds the
//   Clicker by its setup service, iOS pairs it, the app claims it for this phone over the setup service, reads its
//   state, and gives a brand-new one Wi-Fi and its server settings. Each Clicker mode is its own Bluetooth identity, so
//   a Clicker picked while it wasn't yet this iPhone's mouse is picked once more after it restarts as one.
// - Guided Settings step otherwise: the server first makes the Clicker serve this iPhone (it then advertises its mouse
//   identity), and the person taps "Clicker-XXXX-A" in Settings → Bluetooth. iOS hides HID devices from apps, so
//   "connected" only ever comes from `/app/status`.

/// What the attach sheet shows.
public enum AttachPhase: Equatable, Sendable {
    case idle
    /// Waiting on the server or the Clicker; the line says what for.
    case preparing(String)
    /// The system accessory picker is up.
    case picking
    /// Talking to the picked Clicker over Bluetooth.
    case connecting(String)
    /// The Wi-Fi sheet is up (the prompt carries the networks).
    case wifi
    case joiningWifi(String)
    case goingOnline
    /// The Clicker restarted as this iPhone's mouse: one more pick (waits for the person's Continue).
    case pickMouse
    /// Waiting for iOS to connect the Clicker as a mouse.
    case waitingConnected
    /// The guided step: Settings → Bluetooth → tap `bluetoothName` (nil = "the Clicker whose name ends in -A").
    case settings(bluetoothName: String?)
    /// The test-tap target is on screen.
    case testTap
    case done
    case cancelled
    /// The picker found no Clicker and none is known: nothing to fall back to.
    case notFound
    /// This iPhone can't do it; the message says what to do instead.
    case unavailable(String)
    case failed(AttachFailure)
}

public struct AttachFailure: Equatable, Sendable {
    public var message: String
    /// The failure was the test tap: offer "Try the tap again" and "Skip".
    public var atTestTap: Bool
    public init(message: String, atTestTap: Bool = false) { self.message = message; self.atTestTap = atTestTap }
}

/// Where the attach sheet was opened from.
public enum AttachEntry: Equatable, Sendable {
    /// Attach Clicker on the phone.
    case attach
    /// The computer attached a Clicker to this phone ("pending"): only the Bluetooth part is left.
    case finish
}

/// How this attach will go, decided from `/app/status` before anything happens.
public enum AttachRoute: Equatable, Sendable {
    /// AccessorySetupKit. `known` is the Clicker already attached to this phone (nil: none yet, it may be new);
    /// `useHere` = ask the server to make it serve this phone first.
    case accessorySetup(known: RigStatus.Clicker?, useHere: Bool)
    /// The Settings → Bluetooth step.
    case guided(clicker: RigStatus.Clicker, useHere: Bool)
    /// Can't be done from this iPhone; the message says how.
    case unavailable(String)

    public static let oldFirmwareText = "Set up this Clicker's Wi-Fi from an Android phone, or update it."
    public static let oldIOSText = "Set up this Clicker's Wi-Fi from an Android phone, or update this iPhone to iOS 18.4."
    public static let noClickerText = "No Clicker nearby. Plug it in and keep it close, or attach it from the computer: select this phone, then Attach Clicker."

    public static func decide(_ s: RigStatus, accessorySetupAvailable ask: Bool) -> AttachRoute {
        guard let clicker = s.clicker else {
            // No Clicker yet: it may be brand-new, which only the setup service can put on Wi-Fi.
            return ask ? .accessorySetup(known: nil, useHere: false) : .unavailable(oldIOSText)
        }
        let useHere = !(s.me?.active ?? false)
        if ask && clicker.features.iosAttach { return .accessorySetup(known: clicker, useHere: useHere) }
        // A Clicker that never reached the server has no Wi-Fi; only the setup service can give it some.
        if clicker.fw == nil { return .unavailable(ask ? oldFirmwareText : oldIOSText) }
        return .guided(clicker: clicker, useHere: useHere)
    }
}

// MARK: - What the flow talks to

public protocol AttachServer: Sendable {
    func status() async throws(AppApiError) -> RigStatus
    func attach(clickerId: String) async throws(AppApiError) -> RigStatus
    func newClicker() async throws(AppApiError) -> AppNewClickerResponse
    func useClicker() async throws(AppApiError) -> RigStatus
    func testTap(x: Double, y: Double) async throws(AppApiError) -> DeviceAck
}

extension AppApiClient: AttachServer {}

public enum SetupLinkError: Error, Equatable, Sendable {
    /// ATT 0x13: the Clicker understood the JSON but not the command (older firmware and `claim`).
    case rejected
    case disconnected
    case timeout
    case failed(String)
}

/// One Bluetooth connection to a picked Clicker's setup service.
@MainActor public protocol ClickerSetupLink: AnyObject {
    func send(_ command: SetupCommand) async throws(SetupLinkError)
    func readStatus() async throws(SetupLinkError) -> SetupStatus
    /// Sends scan_wifi and returns the `networks` notification that follows.
    func scanWifi() async throws(SetupLinkError) -> [WifiNetwork]
    /// The first status (current or notified) for which `until` is true, or `.timeout`.
    func waitStatus(timeout: Duration, until: @escaping (SetupStatus) -> Bool) async throws(SetupLinkError) -> SetupStatus
    func close()
}

public enum PickResult: Equatable, Sendable {
    /// The person picked a Clicker and iOS added it; `name` is what the picker showed.
    case picked(name: String)
    /// Nothing turned up before the timeout.
    case notFound
    case cancelled
    case failed(String)
}

/// The system accessory picker and connections to what it picked.
@MainActor public protocol AccessoryPicking: AnyObject {
    func pick(timeout: Duration) async -> PickResult
    /// Connects to the accessory picked last (iOS pairs on the first encrypted access).
    func connectPicked() async throws(SetupLinkError) -> ClickerSetupLink
}

public enum WifiAnswer: Equatable, Sendable {
    case join(ssid: String, password: String)
    case cancel
}

/// What only the person can do.
@MainActor public protocol AttachPrompts: AnyObject {
    func wifi(_ prompt: WifiPrompt) async -> WifiAnswer
    /// "Continue" before the second pick; false = cancelled.
    func confirmMousePick() async -> Bool
    /// Resolves once the test-tap target is on screen.
    func showTestTarget() async
    /// True if the target was tapped within `timeout`.
    func tapLanded(within timeout: Duration) async -> Bool
    /// This iPhone's Wi-Fi network, when iOS tells the app.
    func phoneSSID() async -> String?
}

public protocol AttachClock: Sendable {
    var now: ContinuousClock.Instant { get }
    func sleep(for d: Duration) async throws
}

public struct SystemAttachClock: AttachClock {
    public init() {}
    public var now: ContinuousClock.Instant { ContinuousClock.now }
    public func sleep(for d: Duration) async throws { try await Task.sleep(for: d) }
}

// MARK: - The flow

@MainActor public final class AttachFlow {
    public struct Timing: Sendable {
        public var pick: Duration = .seconds(30)
        public var mouseMode: Duration = .seconds(30)
        public var wifiJoin: Duration = .seconds(35)
        public var online: Duration = .seconds(45)
        public var connected: Duration = .seconds(30)
        public var tapLanded: Duration = .seconds(5)
        public var poll: Duration = .seconds(2)
        public init() {}
    }

    /// Where the test tap lands: the middle of the screen, where the sheet shows its target.
    public static let tapPoint = (x: 0.5, y: 0.5)

    private let server: AttachServer
    private let picker: AccessoryPicking
    private let prompts: AttachPrompts
    private let clock: AttachClock
    private let report: (SetupStep, SetupStepState, String?) -> Void
    private let timing: Timing
    public private(set) var phase: AttachPhase = .idle { didSet { onPhase?(phase) } }
    public var onPhase: ((AttachPhase) -> Void)?
    /// The Wi-Fi prompt while `phase == .wifi`.
    public private(set) var wifiPrompt: WifiPrompt?

    public init(server: AttachServer, picker: AccessoryPicking, prompts: AttachPrompts, clock: AttachClock = SystemAttachClock(),
                timing: Timing = Timing(), report: @escaping (SetupStep, SetupStepState, String?) -> Void) {
        self.server = server; self.picker = picker; self.prompts = prompts; self.clock = clock; self.timing = timing
        self.report = report
    }

    private struct Stop: Error { let phase: AttachPhase }

    /// Runs the whole attach for this phone. `phoneId` is this phone (for `claim`); `ask` = AccessorySetupKit can run.
    public func run(_ entry: AttachEntry, phoneId: String?, accessorySetupAvailable ask: Bool) async {
        do {
            let s = try await fetchStatus()
            let pid = phoneId ?? s.you
            // Finishing an attach the computer started: the Clicker may already be connected (an earlier bond).
            if entry == .finish, s.me?.clickerConnected == true {
                report(.clickerConnected, .done, nil)
                try await testTap()
                return
            }
            switch AttachRoute.decide(s, accessorySetupAvailable: ask) {
            case .unavailable(let text):
                phase = .unavailable(text)
            case .guided(let clicker, let useHere):
                try await guided(clicker, useHere: useHere)
                try await testTap()
            case .accessorySetup(let known, let useHere):
                try await accessorySetup(known: known, useHere: useHere, phoneId: pid)
                try await testTap()
            }
        } catch let stop as Stop {
            phase = stop.phase
        } catch is CancellationError {
            phase = .cancelled
        } catch {
            phase = .failed(AttachFailure(message: "Something went wrong. Try again."))
        }
    }

    /// "Try the tap again" after a failed test tap.
    public func retryTestTap() async {
        do { try await testTap() } catch let stop as Stop { phase = stop.phase } catch { phase = .cancelled }
    }

    /// "Skip" after a failed test tap.
    public func skipTestTap() {
        report(.testTap, .skipped, "Not needed")
        phase = .done
    }

    // MARK: AccessorySetupKit

    private func accessorySetup(known: RigStatus.Clicker?, useHere: Bool, phoneId: String?) async throws {
        if let known {
            if useHere {
                phase = .preparing("Getting \(known.name) ready for this iPhone…")
                _ = try await serveThisPhone()
            }
            // Pick the Clicker in its mouse identity, so iOS pairs the side it will use.
            phase = .preparing("Getting \(known.name) ready for this iPhone…")
            _ = try await waitServer(timeout: timing.mouseMode) { s in !s.bridge.online || Self.servesHereAsMouse(s) }
        }

        report(.clickerFound, .active, nil)
        phase = .picking
        let name: String
        switch await picker.pick(timeout: timing.pick) {
        case .picked(let n):
            name = n
        case .cancelled:
            report(.clickerFound, .failed, "Cancelled on the phone")
            throw Stop(phase: .cancelled)
        case .notFound:
            report(.clickerFound, .failed, "No Clicker nearby. Plug it in and keep it close.")
            if let known { return try await guided(known, useHere: false) }
            throw Stop(phase: .notFound)
        case .failed(let message):
            report(.clickerFound, .failed, message)
            throw Stop(phase: .failed(AttachFailure(message: message)))
        }
        report(.clickerFound, .done, name)

        phase = .connecting(name)
        report(.clickerConnected, .active, nil)
        let link = try await connect()
        defer { link.close() }
        try await claim(link, phoneId: phoneId)
        let first = try await read(link)

        // Which Clicker is this? One this account knows, or a brand-new one.
        var fresh: AppNewClickerResponse?
        if let rig = first.rigId, rig == known?.id {
            // Already attached to this phone.
        } else if let rig = first.rigId {
            do {
                _ = try await server.attach(clickerId: rig)
            } catch where error.code == "not_found" {
                // Set up for another account (or deleted there): it becomes a new Clicker of this one.
                fresh = try await createClicker()
            } catch {
                throw Stop(phase: .failed(AttachFailure(message: error.message)))
            }
        } else {
            fresh = try await createClicker()
        }

        // Wi-Fi: only when it isn't on a network already.
        if first.wifiConnected {
            report(.clickerWifi, .skipped, "Not needed")
        } else {
            try await joinWifi(link)
        }

        // Server settings for a new Clicker, then wait until it is online.
        if let fresh {
            try await send(link, .setServer(origin: fresh.origin, rigId: fresh.clickerId, bridgeToken: fresh.bridgeToken))
        }
        if fresh == nil && first.online {
            report(.clickerOnline, .done, nil)
        } else {
            phase = .goingOnline
            report(.clickerOnline, .active, nil)
            let st: SetupStatus
            do {
                st = try await link.waitStatus(timeout: timing.online) { $0.online || $0.serverFailed }
            } catch .timeout {
                try fail(.clickerOnline, "The Clicker can't reach esp-auto. Check the Wi-Fi.")
            } catch {
                try fail(.clickerOnline, Self.linkText(error))
            }
            if !st.online { try fail(.clickerOnline, ClickerSetupText.serverFailure(st)) }
            report(.clickerOnline, .done, nil)
        }
        link.close()

        // Picked while it wasn't this iPhone's mouse: it restarts as one (the server switches it), then one more pick.
        if first.mode != ClickerCard.mouseMode {
            try await pickMouseIdentity(phoneId: phoneId)
        }

        // iOS connects the paired mouse by itself; the server is the only one that can see it.
        phase = .waitingConnected
        let s = try await waitServer(timeout: timing.connected) { $0.me?.clickerConnected == true }
        if s.me?.clickerConnected == true {
            report(.clickerConnected, .done, nil)
            return
        }
        guard let clicker = s.clicker else {
            try fail(.clickerConnected, "The Clicker isn't attached to this phone any more. Try again.")
        }
        try await guided(clicker, useHere: !(s.me?.active ?? false))
    }

    private func pickMouseIdentity(phoneId: String?) async throws {
        phase = .preparing("The Clicker restarts as this iPhone's mouse…")
        var s = try await waitServer(timeout: timing.mouseMode) { Self.servesHereAsMouse($0) || ($0.bridge.online && $0.servedElsewhere != nil) }
        if s.servedElsewhere != nil {
            s = try await serveThisPhone()
            s = try await waitServer(timeout: timing.mouseMode) { Self.servesHereAsMouse($0) }
        }
        guard Self.servesHereAsMouse(s) else {
            try fail(.clickerConnected, "The Clicker didn't come back as this iPhone's mouse. Check that it is plugged in, then try again.")
        }
        phase = .pickMouse
        guard await prompts.confirmMousePick() else { throw Stop(phase: .cancelled) }
        phase = .picking
        switch await picker.pick(timeout: timing.pick) {
        case .picked(let name):
            phase = .connecting(name)
            let link = try await connect()
            try await claim(link, phoneId: phoneId)
            link.close()
        case .cancelled:
            throw Stop(phase: .cancelled)
        case .notFound, .failed:
            // Settings can pair it just as well.
            if let clicker = s.clicker { try await settingsStep(clicker) }
        }
    }

    private func joinWifi(_ link: ClickerSetupLink) async throws {
        report(.clickerWifi, .active, nil)
        let phoneSSID = await prompts.phoneSSID()
        var error: String?
        while true {
            let networks = (try? await link.scanWifi()) ?? []
            let prompt = WifiPrompt.make(networks: networks, phoneSSID: phoneSSID, error: error)
            wifiPrompt = prompt
            phase = .wifi
            guard case .join(let ssid, let password) = await prompts.wifi(prompt) else {
                wifiPrompt = nil
                report(.clickerWifi, .failed, "Cancelled on the phone")
                throw Stop(phase: .cancelled)
            }
            wifiPrompt = nil
            let cmd = SetupCommand.setWifi(ssid: ssid, password: password)
            guard cmd.isValid else { error = "That network name or password is too long."; continue }
            phase = .joiningWifi(ssid)
            try await send(link, cmd)
            do {
                let st = try await link.waitStatus(timeout: timing.wifiJoin) { $0.wifi == "connected" || $0.wifi == "failed" }
                if st.wifiConnected { report(.clickerWifi, .done, st.ssid ?? ssid); return }
                error = ClickerSetupText.wifiFailure(st.err)
            } catch .timeout {
                error = ClickerSetupText.wifiFailure("timeout")
            } catch {
                try fail(.clickerWifi, Self.linkText(error))
            }
            report(.clickerWifi, .failed, error)
        }
    }

    // MARK: Guided Settings step

    private func guided(_ clicker: RigStatus.Clicker, useHere: Bool) async throws {
        if useHere {
            phase = .preparing("Getting \(clicker.name) ready for this iPhone…")
            _ = try await serveThisPhone()
        }
        if (try? await server.status())?.me?.clickerConnected == true {
            report(.clickerConnected, .done, nil)
            return
        }
        try await settingsStep(clicker)
    }

    /// Settings → Bluetooth → tap the Clicker; done when the server sees it connected to this iPhone. No time limit:
    /// the person may take a while in Settings (closing the sheet cancels).
    private func settingsStep(_ clicker: RigStatus.Clicker) async throws {
        let bt = ClickerFirmware.bluetoothName(displayName: clicker.name, fw: clicker.fw)
        phase = .settings(bluetoothName: bt)
        report(.clickerConnected, .active, "Settings → Bluetooth → \(bt ?? "the Clicker ending in -A")")
        while true {
            try Task.checkCancellation()
            if let s = try? await server.status() {
                if s.me?.clickerConnected == true { report(.clickerConnected, .done, nil); return }
                if s.clicker == nil { try fail(.clickerConnected, "The Clicker was detached from this phone.") }
                if let other = s.servedElsewhere {
                    try fail(.clickerConnected, "The Clicker moved to \(other.name). Tap Use it here, then try again.")
                }
            }
            try await clock.sleep(for: timing.poll)
        }
    }

    // MARK: Test tap

    private func testTap() async throws {
        report(.testTap, .active, nil)
        phase = .testTap
        await prompts.showTestTarget()
        let ack: DeviceAck
        do {
            ack = try await server.testTap(x: Self.tapPoint.x, y: Self.tapPoint.y)
        } catch {
            try failTap(error.message)
        }
        guard ack.ok else {
            try failTap(ack.err == "ble_disconnected"
                ? "The Clicker isn't connected to this iPhone. Check Bluetooth, then try the tap again."
                : "The test tap didn't land. Try again.")
        }
        guard await prompts.tapLanded(within: timing.tapLanded) else {
            try failTap("The tap didn't reach the screen. Check that AssistiveTouch is on, then try again.")
        }
        report(.testTap, .done, "Tapped")
        phase = .done
    }

    private func failTap(_ message: String) throws -> Never {
        report(.testTap, .failed, message)
        throw Stop(phase: .failed(AttachFailure(message: message, atTestTap: true)))
    }

    // MARK: Helpers

    /// Serving this phone, online, in iPhone (mouse) mode.
    static func servesHereAsMouse(_ s: RigStatus) -> Bool {
        s.bridge.online && s.bridge.mode == ClickerCard.mouseMode && (s.me?.active ?? false)
    }

    private func fail(_ step: SetupStep, _ message: String) throws -> Never {
        report(step, .failed, message)
        throw Stop(phase: .failed(AttachFailure(message: message)))
    }

    private func fetchStatus() async throws -> RigStatus {
        do { return try await server.status() } catch { throw Stop(phase: .failed(AttachFailure(message: error.message))) }
    }

    private func serveThisPhone() async throws -> RigStatus {
        do { return try await server.useClicker() } catch { throw Stop(phase: .failed(AttachFailure(message: error.message))) }
    }

    private func createClicker() async throws -> AppNewClickerResponse {
        do { return try await server.newClicker() } catch { throw Stop(phase: .failed(AttachFailure(message: error.message))) }
    }

    /// Polls `/app/status` until `until` holds (returns that status) or `timeout` passes (returns the last one).
    @discardableResult
    private func waitServer(timeout: Duration, _ until: (RigStatus) -> Bool) async throws -> RigStatus {
        let deadline = clock.now + timeout
        var last = try await fetchStatus()
        while !until(last) {
            guard clock.now < deadline else { return last }
            try await clock.sleep(for: timing.poll)
            if let s = try? await server.status() { last = s }
        }
        return last
    }

    private func connect() async throws -> ClickerSetupLink {
        do { return try await picker.connectPicked() } catch {
            report(.clickerConnected, .failed, "Bluetooth pairing didn't finish. Try again.")
            throw Stop(phase: .failed(AttachFailure(message: "Bluetooth pairing didn't finish. Keep the Clicker close and try again.")))
        }
    }

    private func claim(_ link: ClickerSetupLink, phoneId: String?) async throws {
        guard let phoneId else { return }
        do { try await link.send(.claim(phoneId: phoneId)) } catch .rejected {
            // Older firmware: no claim; the server's select_phone does without it.
        } catch {
            try fail(.clickerConnected, Self.linkText(error))
        }
    }

    private func read(_ link: ClickerSetupLink) async throws -> SetupStatus {
        do { return try await link.readStatus() } catch { try fail(.clickerConnected, Self.linkText(error)) }
    }

    private func send(_ link: ClickerSetupLink, _ cmd: SetupCommand) async throws {
        var step = SetupStep.clickerWifi
        if case .setServer = cmd { step = .clickerOnline }
        do { try await link.send(cmd) } catch { try fail(step, Self.linkText(error)) }
    }

    static func linkText(_ e: SetupLinkError) -> String {
        switch e {
        case .disconnected: "The Clicker disconnected. Keep it close to this iPhone and try again."
        case .timeout: "The Clicker didn't answer. Keep it close to this iPhone and try again."
        case .rejected: "The Clicker refused that. Update it, then try again."
        case .failed(let m): m
        }
    }
}
