import Foundation
import os

// Attach Clicker on iPhone (decisions §4.2–4.4, brief "Attach Clicker"). The flow is written against small protocols so
// every path runs in tests with fakes: the server (/app/*), the system accessory picker (AccessorySetupKit), the setup
// link to a picked Clicker (CoreBluetooth), the person (Wi-Fi password, the test-tap target), and a clock.
//
// Two ways to do the Bluetooth part:
// - AccessorySetupKit (iOS ≥ 18.4 and a Clicker with fw ≥ 0.3.0, one that never reached Phonepilot, or no Clicker known
//   yet): the system sheet finds the Clicker by its setup service, iOS pairs it, the app claims it for this phone over
//   the setup service, reads its state, and gives it whatever it still lacks: Wi-Fi, and server settings (a brand-new
//   Clicker's, or a fresh key for the Clicker already attached to this phone). Each Clicker mode is its own Bluetooth
//   identity, so a Clicker picked while it wasn't yet this iPhone's mouse is picked once more after it restarts as one.
// - Guided Settings step otherwise: the server first makes the Clicker serve this iPhone (it then advertises its mouse
//   identity), and the person taps "Phonepilot Keyboard XXXX-A" (fw ≥ 0.3.7; "Tappet Keyboard XXXX-A" on 0.3.6, "Clicker-XXXX-A" before) in Settings → Bluetooth. iOS hides HID devices from apps, so
//   "connected" only ever comes from `/app/status`. This path can't reach the setup service, so it can't give the Clicker
//   Wi-Fi: a Clicker that isn't online is set up on the computer over USB, and the flow waits until it is online.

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
    /// The guided step: Settings → Bluetooth → tap `bluetoothName` (nil = `ClickerFirmware.bluetoothNameFallback`).
    case settings(bluetoothName: String?)
    /// The guided step with a Clicker that isn't online: this iPhone can't give it Wi-Fi, so the message says to set it up
    /// on the computer. Moves on by itself once Phonepilot sees the Clicker online.
    case waitingOnline(String)
    /// Waiting for AssistiveTouch before the test tap: without it iOS ignores the Keyboard's pointer, so the tap could
    /// only fail. Moves on by itself once the app sees it on (or the person says it is).
    case needsAssistiveTouch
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
    /// The computer attached a Clicker to this phone ("pending"). The Bluetooth part is left, and whatever the Clicker
    /// itself still lacks (the computer may have created it without setting it up): Wi-Fi and server settings over the
    /// setup service, or, on the guided path, waiting until it is set up on the computer. A Clicker that is already
    /// connected to this iPhone goes straight to the test tap.
    case finish
}

/// How this attach will go, decided from `/app/status` before anything happens.
public enum AttachRoute: Equatable, Sendable {
    /// AccessorySetupKit. `known` is the Clicker already attached to this phone (nil: none yet, it may be new), the one
    /// the picked Clicker is expected to be; `useHere` = ask the server to make it serve this phone first.
    case accessorySetup(known: RigStatus.Clicker?, useHere: Bool)
    /// The Settings → Bluetooth step (after waiting for a Clicker that isn't online to be set up on the computer).
    case guided(clicker: RigStatus.Clicker, useHere: Bool)
    /// Can't be done from this iPhone; the message says how.
    case unavailable(String)

    /// The guided path with a Clicker that never reached Phonepilot: this iPhone can't give it Wi-Fi.
    public static let oldFirmwareText =
        "This iPhone can't give this Phonepilot Keyboard its Wi-Fi. Set it up on the computer: plug it in with a USB cable, open Phonepilot and choose Attach Phonepilot Keyboard."
    /// No Clicker known and no AccessorySetupKit (iOS before 18.4): nothing here can give a new Clicker Wi-Fi.
    public static let oldIOSText =
        "Update this iPhone to iOS 18.4 to set up a new Phonepilot Keyboard here, or set it up on the computer: plug it in with a USB cable, open Phonepilot and choose Attach Phonepilot Keyboard."
    /// No Clicker known and the picker found none (or was closed, or couldn't add it). A single press of the Clicker's
    /// button puts it in pairing mode.
    public static let noClickerText = "Press the Phonepilot Keyboard's button once to enter pairing mode, then try again — or on the computer, select this phone, then Attach Phonepilot Keyboard."

    public static func decide(_ s: RigStatus, accessorySetupAvailable ask: Bool) -> AttachRoute {
        guard let clicker = s.clicker else {
            // No Clicker yet: it may be brand-new, which only the setup service can put on Wi-Fi.
            return ask ? .accessorySetup(known: nil, useHere: false) : .unavailable(oldIOSText)
        }
        let useHere = !(s.me?.active ?? false)
        if ask && clicker.features.iosAttach { return .accessorySetup(known: clicker, useHere: useHere) }
        // A Clicker that never reached the server (the computer created it and didn't finish setting it up) has no Wi-Fi
        // and an unknown firmware. Only the setup service can give it Wi-Fi from here: try the picker; the guided step
        // (picker finds nothing, or no AccessorySetupKit) waits for it to be set up on the computer. The server can't
        // switch a Clicker it never saw, so no "use it here" first.
        if clicker.fw == nil {
            return ask ? .accessorySetup(known: clicker, useHere: false) : .guided(clicker: clicker, useHere: false)
        }
        return .guided(clicker: clicker, useHere: useHere)
    }
}

// MARK: - What the flow talks to

public protocol AttachServer: Sendable {
    func status() async throws(AppApiError) -> RigStatus
    func attach(clickerId: String) async throws(AppApiError) -> RigStatus
    func newClicker() async throws(AppApiError) -> AppNewClickerResponse
    /// A fresh key for this phone's attached Clicker (the old one stops working).
    func bridgeToken() async throws(AppApiError) -> AppBridgeTokenResponse
    /// The origin a Clicker is given in `set_server`.
    var setupOrigin: String { get }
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
    /// Adding or pairing the picked Clicker failed; the message says why.
    case failed(String)
    /// iOS wouldn't run the picker (app not on screen, Bluetooth off for the app): the message says what to fix.
    case blocked(String)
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
    /// Whether AssistiveTouch is on, as far as the app knows (detected, or the person said so).
    var assistiveTouchOn: Bool { get }
    /// Resolves true once AssistiveTouch is on; false when the attach was closed first.
    func waitForAssistiveTouch() async -> Bool
}

public extension AttachPrompts {
    var assistiveTouchOn: Bool { true }
    func waitForAssistiveTouch() async -> Bool { true }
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
        /// How long a Clicker that has just restarted may take to join the Wi-Fi it already has before we ask for one.
        public var settle: Duration = .seconds(30)
        public var online: Duration = .seconds(45)
        public var connected: Duration = .seconds(30)
        public var tapLanded: Duration = .seconds(5)
        public var poll: Duration = .seconds(2)
        public init() {}
    }

    /// Where the test tap lands: the middle of the screen, where the sheet shows its target.
    public static let tapPoint = (x: 0.5, y: 0.5)

    public static let cancelledText = "Cancelled on the phone."
    public static let closedText = "Cancelled on the phone: the attach sheet was closed."

    private let server: AttachServer
    private let picker: AccessoryPicking
    private let prompts: AttachPrompts
    private let clock: AttachClock
    private let report: (SetupStep, SetupStepState, String?) -> Void
    private let flushReports: () async -> Void
    private let timing: Timing
    private let log = Log.attach
    public private(set) var phase: AttachPhase = .idle {
        didSet {
            if phase != oldValue { log.notice("phase \(String(describing: self.phase), privacy: .public)") }
            onPhase?(phase)
        }
    }
    public var onPhase: ((AttachPhase) -> Void)?
    /// The Wi-Fi prompt while `phase == .wifi`.
    public private(set) var wifiPrompt: WifiPrompt?
    /// The step being worked on: an exit nobody reported yet is reported as this step failing.
    private var current: SetupStep = .clickerFound

    /// `report` hands one setup-progress report to the server's queue (in call order); `flush` waits until every report
    /// handed over so far was sent (or given up on). Each run ends with a flush.
    public init(server: AttachServer, picker: AccessoryPicking, prompts: AttachPrompts, clock: AttachClock = SystemAttachClock(),
                timing: Timing = Timing(), report: @escaping (SetupStep, SetupStepState, String?) -> Void,
                flush: @escaping () async -> Void = {}) {
        self.server = server; self.picker = picker; self.prompts = prompts; self.clock = clock; self.timing = timing
        self.report = report
        self.flushReports = flush
    }

    /// Ends the flow in `phase`. `reported` = the failure was already reported to the server with its own detail.
    private struct Stop: Error {
        let phase: AttachPhase
        var reported = false
    }

    /// Runs the whole attach for this phone. `phoneId` is this phone (for `claim`); `ask` = AccessorySetupKit can run.
    public func run(_ entry: AttachEntry, phoneId: String?, accessorySetupAvailable ask: Bool) async {
        log.notice("run start: entry=\(String(describing: entry), privacy: .public) phoneId=\(phoneId ?? "nil", privacy: .public) accessorySetup=\(ask, privacy: .public)")
        current = .clickerFound
        do {
            let s = try await fetchStatus()
            let pid = phoneId ?? s.you
            if phoneId == nil { log.notice("phone id from status: \(pid ?? "nil", privacy: .public)") }
            // Finishing an attach the computer started: the Clicker may already be connected (an earlier bond).
            if entry == .finish, s.me?.clickerConnected == true {
                log.notice("finish: the Clicker is already connected to this iPhone; straight to the test tap")
                say(.clickerConnected, .done)
                try await testTap()
            } else {
                let route = AttachRoute.decide(s, accessorySetupAvailable: ask)
                log.notice("route: \(String(describing: route), privacy: .public)")
                switch route {
                case .unavailable(let text):
                    throw Stop(phase: .unavailable(text))
                case .guided(let clicker, let useHere):
                    try await guided(clicker, useHere: useHere)
                    try await testTap()
                case .accessorySetup(let known, let useHere):
                    try await accessorySetup(known: known, useHere: useHere, phoneId: pid)
                    try await testTap()
                }
            }
        } catch {
            end(error)
        }
        log.notice("run end: phase=\(String(describing: self.phase), privacy: .public); flushing reports")
        await flushReports()
        log.notice("run end: reports flushed")
    }

    /// "Try the tap again" after a failed test tap.
    public func retryTestTap() async {
        log.notice("retry test tap")
        do { try await testTap() } catch { end(error) }
        await flushReports()
    }

    /// "Skip" after a failed test tap.
    public func skipTestTap() {
        log.notice("test tap skipped")
        say(.testTap, .skipped, "Not needed")
        phase = .done
    }

    /// Every way out other than success: the phase, plus a `failed` report of the current step unless one was sent.
    private func end(_ error: Error) {
        let next: AttachPhase
        let detail: String
        switch error {
        case let stop as Stop:
            next = stop.phase
            if stop.reported {
                log.notice("stopped (already reported): \(String(describing: next), privacy: .public)")
                phase = next
                return
            }
            detail = Self.exitDetail(next)
        case is CancellationError:
            next = .cancelled
            detail = Self.closedText
        default:
            next = .failed(AttachFailure(message: "Something went wrong. Try again."))
            detail = "Something went wrong on the iPhone (\(error)). Try again."
        }
        log.error("stopped at \(self.current.rawValue, privacy: .public): \(String(describing: error), privacy: .public) → \(String(describing: next), privacy: .public)")
        say(current, .failed, detail)
        phase = next
    }

    static func exitDetail(_ phase: AttachPhase) -> String {
        switch phase {
        case .failed(let f): f.message
        case .cancelled: cancelledText
        case .notFound: AttachRoute.noClickerText
        case .unavailable(let text): text
        default: "Stopped on the iPhone. Try again."
        }
    }

    // MARK: AccessorySetupKit

    private func accessorySetup(known: RigStatus.Clicker?, useHere: Bool, phoneId: String?) async throws {
        current = .clickerFound
        if let known {
            log.notice("known Clicker \(known.id, privacy: .public) (\(known.name, privacy: .public), fw \(known.fw ?? "?", privacy: .public)); useHere=\(useHere, privacy: .public)")
            say(.clickerFound, .active, "Getting \(known.name) ready for this iPhone")
            if useHere {
                phase = .preparing("Getting \(known.name) ready for this iPhone…")
                _ = try await serveThisPhone()
            }
            // Pick the Clicker in its mouse identity, so iOS pairs the side it will use.
            phase = .preparing("Getting \(known.name) ready for this iPhone…")
            let s = try await waitServer(timeout: timing.mouseMode) { s in !s.bridge.online || Self.servesHereAsMouse(s) }
            if !Self.servesHereAsMouse(s) { log.notice("the Clicker isn't this iPhone's mouse yet; opening the picker anyway") }
        } else {
            log.notice("no Clicker known: it may be brand-new")
        }

        say(.clickerFound, .active, "Pick the Phonepilot Keyboard in the list on the iPhone")
        phase = .picking
        log.notice("picker: opening (timeout \(String(describing: self.timing.pick), privacy: .public))")
        let result = await picker.pick(timeout: timing.pick)
        log.notice("picker: \(String(describing: result), privacy: .public)")
        let name: String
        switch result {
        case .picked(let n):
            name = n
        case .cancelled:
            guard known == nil else {
                say(.clickerFound, .failed, Self.cancelledText)
                throw Stop(phase: .cancelled, reported: true)
            }
            say(.clickerFound, .failed, "Picker closed without a Phonepilot Keyboard. \(AttachRoute.noClickerText)")
            throw Stop(phase: .notFound, reported: true)
        case .notFound:
            if let known {
                say(.clickerFound, .failed, "No Phonepilot Keyboard found nearby; using Settings → Bluetooth instead.")
                return try await guided(known, useHere: false)
            }
            say(.clickerFound, .failed, "No Phonepilot Keyboard found nearby. \(AttachRoute.noClickerText)")
            throw Stop(phase: .notFound, reported: true)
        case .failed(let message):
            guard known == nil else {
                say(.clickerFound, .failed, message)
                throw Stop(phase: .failed(AttachFailure(message: message)), reported: true)
            }
            say(.clickerFound, .failed, "Adding the Phonepilot Keyboard failed. \(AttachRoute.noClickerText)")
            throw Stop(phase: .failed(AttachFailure(message: AttachRoute.noClickerText)), reported: true)
        case .blocked(let message):
            say(.clickerFound, .failed, message)
            throw Stop(phase: .failed(AttachFailure(message: message)), reported: true)
        }
        say(.clickerFound, .done, name)

        phase = .connecting(name)
        say(.clickerConnected, .active)
        let link = try await connect()
        defer { link.close() }
        try await claim(link, phoneId: phoneId)
        let first = try await read(link)
        // fw 0.3.1 while serving another phone: this is a setup-only link (no taps, dropped after 120 s unless the server
        // selects this phone), and the status shows the phone the Clicker serves. That's expected: attach right away.
        if let other = first.phoneId, let phoneId, other != phoneId {
            log.notice("setup-only link: the Clicker serves phone \(other, privacy: .public), not this one (\(phoneId, privacy: .public)); attaching now")
        }

        // Which Clicker is this? The one attached to this phone (`known`), another one this account knows, or one with no
        // server settings: the attached one when Phonepilot has never seen that one online, else a brand-new one.
        var fresh: AppNewClickerResponse?
        /// No server settings, but it is the Clicker attached to this phone: give it that Clicker's id and a fresh key.
        var blankKnown: RigStatus.Clicker?
        // A blank Clicker can't be the attached one if Phonepilot sees that one online right now.
        let knownOnline = first.rigId == nil && known != nil ? Self.isOnline(known!, try? await fetchStatus()) : false
        if let rig = first.rigId, rig == known?.id {
            log.notice("the picked Clicker is the one already attached (\(rig, privacy: .public))")
        } else if first.rigId == nil, let known, !knownOnline {
            log.notice("the picked Clicker has no server settings: it is \(known.id, privacy: .public), attached to this phone and not online")
            blankKnown = known
        } else if let rig = first.rigId {
            do {
                _ = try await apiCall("attach \(rig)") { () async throws(AppApiError) in try await server.attach(clickerId: rig) }
            } catch where error.code == "not_found" {
                // Set up for another account (or deleted there): it becomes a new Clicker of this one.
                log.notice("attach \(rig, privacy: .public): not in this account; making it a new Clicker")
                fresh = try await createClicker()
            } catch {
                throw Stop(phase: .failed(AttachFailure(message: error.message)))
            }
        } else {
            log.notice("the picked Clicker has no server settings: a new Clicker")
            fresh = try await createClicker()
        }

        // Wi-Fi: only when it isn't on a network already.
        // A Clicker that has just restarted (plugging it in starts it) says "connecting" while it joins the Wi-Fi it
        // already has: wait for that to end, or a Clicker that is fine would be asked for Wi-Fi again.
        var onWifi = first.wifiConnected
        if first.wifi == "connecting" {
            let settled = try? await link.waitStatus(timeout: timing.settle) { $0.wifi != "connecting" }
            onWifi = settled?.wifiConnected ?? false
        }
        let joined = !onWifi
        if joined {
            try await joinWifi(link)
        } else {
            say(.clickerWifi, .skipped, "Not needed")
        }

        // Server settings when it lacks them (or Phonepilot refused its key), then wait until it is online.
        current = .clickerOnline
        /// The Clicker whose key this attach may renew: the one now attached to this phone.
        let keyFor = fresh?.clickerId ?? blankKnown?.id ?? first.rigId
        var settings = fresh.map { ServerSettings(origin: $0.origin, clickerId: $0.clickerId, token: $0.bridgeToken) }
        var renewed = false
        /// What the Clicker said last before set_server: a stale `auth_failed` must not end the wait for new settings.
        var before = first
        if let blankKnown {
            settings = try await renewKey(blankKnown.id)
            renewed = true
        } else if fresh == nil, let rig = first.rigId {
            // Its own settings, unless it has none in effect or Phonepilot refused its key: then a fresh key for it.
            if joined { before = try await read(link) }
            if before.server == "unset" || before.server == "auth_failed" {
                log.notice("the Clicker's server state is \(before.server, privacy: .public): a fresh key for \(rig, privacy: .public)")
                settings = try await renewKey(rig)
                renewed = true
            }
        }
        if settings == nil && first.online {
            say(.clickerOnline, .done)
        } else {
            phase = .goingOnline
            say(.clickerOnline, .active)
            if let settings { try await sendServer(link, settings) }
            /// Settings were just sent to a Clicker that had reported a failure: that status is stale until it changes.
            var stale = settings != nil && before.serverFailed
            while true {
                let st: SetupStatus
                do {
                    var changed = !stale
                    st = try await link.waitStatus(timeout: timing.online) { s in
                        if !changed {
                            if s.serverFailed { return false }
                            changed = true
                        }
                        return s.online || s.serverFailed
                    }
                } catch .timeout {
                    log.error("online: no answer within \(String(describing: self.timing.online), privacy: .public)")
                    try fail(.clickerOnline, "The Phonepilot Keyboard can't reach Phonepilot. Check the Wi-Fi.")
                } catch {
                    log.error("online: link error \(String(describing: error), privacy: .public)")
                    try fail(.clickerOnline, Self.linkText(error))
                }
                log.notice("online: \(st.logLine, privacy: .public)")
                if st.online { break }
                // Phonepilot refused its key: one fresh key, once per attach.
                if st.server == "auth_failed", !renewed, let keyFor {
                    renewed = true
                    log.notice("online: key refused; a fresh key for \(keyFor, privacy: .public)")
                    try await sendServer(link, try await renewKey(keyFor))
                    stale = true
                    continue
                }
                try fail(.clickerOnline, ClickerSetupText.serverFailure(st))
            }
            say(.clickerOnline, .done)
        }
        link.close()
        current = .clickerConnected

        // Picked while it wasn't this iPhone's mouse: it restarts as one (the server switches it), then one more pick.
        if first.mode != ClickerCard.mouseMode {
            log.notice("picked in mode \(first.mode, privacy: .public): waiting for it to restart as this iPhone's mouse")
            try await pickMouseIdentity(phoneId: phoneId)
        }

        // iOS connects the paired mouse by itself; the server is the only one that can see it.
        phase = .waitingConnected
        current = .clickerConnected
        let s = try await waitServer(timeout: timing.connected) { $0.me?.clickerConnected == true }
        if s.me?.clickerConnected == true {
            say(.clickerConnected, .done)
            return
        }
        log.notice("the mouse didn't connect within \(String(describing: self.timing.connected), privacy: .public); falling back to Settings")
        guard let clicker = s.clicker else {
            try fail(.clickerConnected, "The Phonepilot Keyboard isn't attached to this phone any more. Try again.")
        }
        try await guided(clicker, useHere: !(s.me?.active ?? false))
    }

    private func pickMouseIdentity(phoneId: String?) async throws {
        current = .clickerConnected
        phase = .preparing("The Phonepilot Keyboard is restarting for this iPhone…")
        var s = try await waitServer(timeout: timing.mouseMode) { Self.servesHereAsMouse($0) || ($0.bridge.online && $0.servedElsewhere != nil) }
        if let other = s.servedElsewhere {
            log.notice("the Clicker serves \(other.id, privacy: .public) (\(other.name, privacy: .public)): use it here")
            s = try await serveThisPhone()
            s = try await waitServer(timeout: timing.mouseMode) { Self.servesHereAsMouse($0) }
        }
        guard Self.servesHereAsMouse(s) else {
            try fail(.clickerConnected, "The Phonepilot Keyboard didn't restart for this iPhone. Check that it is plugged in, then try again.")
        }
        phase = .pickMouse
        guard await prompts.confirmMousePick() else {
            log.notice("second pick: the person didn't continue")
            throw Stop(phase: .cancelled)
        }
        phase = .picking
        let result = await picker.pick(timeout: timing.pick)
        log.notice("picker (mouse): \(String(describing: result), privacy: .public)")
        switch result {
        case .picked(let name):
            phase = .connecting(name)
            let link = try await connect()
            try await claim(link, phoneId: phoneId)
            link.close()
        case .cancelled:
            throw Stop(phase: .cancelled)
        case .notFound, .failed, .blocked:
            // Settings can pair it just as well.
            if let clicker = s.clicker { try await settingsStep(clicker) }
        }
    }

    private func joinWifi(_ link: ClickerSetupLink) async throws {
        say(.clickerWifi, .active)
        let phoneSSID = await prompts.phoneSSID()
        var error: String?
        while true {
            let networks: [WifiNetwork]
            do { networks = try await link.scanWifi() } catch {
                log.error("scan_wifi: \(String(describing: error), privacy: .public)")
                networks = []
            }
            log.notice("scan_wifi: \(networks.count) networks; phone SSID \(phoneSSID ?? "unknown", privacy: .public)")
            let prompt = WifiPrompt.make(networks: networks, phoneSSID: phoneSSID, error: error)
            wifiPrompt = prompt
            phase = .wifi
            guard case .join(let ssid, let password) = await prompts.wifi(prompt) else {
                wifiPrompt = nil
                say(.clickerWifi, .failed, Self.cancelledText)
                throw Stop(phase: .cancelled, reported: true)
            }
            wifiPrompt = nil
            let cmd = SetupCommand.setWifi(ssid: ssid, password: password)
            guard cmd.isValid else { error = "That network name or password is too long."; continue }
            phase = .joiningWifi(ssid)
            log.notice("set_wifi ssid=\(ssid, privacy: .public) (password not logged)")
            try await send(link, cmd)
            do {
                let st = try await link.waitStatus(timeout: timing.wifiJoin) { $0.wifi == "connected" || $0.wifi == "failed" }
                log.notice("wifi: \(st.logLine, privacy: .public)")
                if st.wifiConnected { say(.clickerWifi, .done, st.ssid ?? ssid); return }
                error = ClickerSetupText.wifiFailure(st.err)
            } catch .timeout {
                log.error("wifi: no answer within \(String(describing: self.timing.wifiJoin), privacy: .public)")
                error = ClickerSetupText.wifiFailure("timeout")
            } catch {
                log.error("wifi: link error \(String(describing: error), privacy: .public)")
                try fail(.clickerWifi, Self.linkText(error))
            }
            say(.clickerWifi, .failed, error)
        }
    }

    // MARK: Guided Settings step

    private func guided(_ clicker: RigStatus.Clicker, useHere: Bool) async throws {
        var clicker = clicker, useHere = useHere
        current = .clickerConnected
        log.notice("guided step for \(clicker.id, privacy: .public) (fw \(clicker.fw ?? "?", privacy: .public)); useHere=\(useHere, privacy: .public)")
        // This path can't give the Clicker Wi-Fi. Not online: wait until it is (set up on the computer, or plugged in).
        if let s = try? await apiCall("status", { () async throws(AppApiError) in try await server.status() }), s.clicker != nil, !s.bridge.online {
            let online = try await waitOnline(clicker)
            clicker = online.clicker ?? clicker
            useHere = !(online.me?.active ?? false)
            current = .clickerConnected
        }
        if useHere {
            phase = .preparing("Getting \(clicker.name) ready for this iPhone…")
            _ = try await serveThisPhone()
        }
        if (try? await apiCall("status") { () async throws(AppApiError) in try await server.status() })?.me?.clickerConnected == true {
            say(.clickerConnected, .done)
            return
        }
        try await settingsStep(clicker)
    }

    public static let offlineText =
        "The Phonepilot Keyboard is offline. Check that it is plugged in. If it lost its Wi-Fi, set it up on the computer: plug it in with a USB cable, open Phonepilot and choose Attach Phonepilot Keyboard."

    /// A Clicker that isn't online, on a path that can't give it Wi-Fi: one that never reached Phonepilot is set up on the
    /// computer over USB; one that was online before gets a short grace (it may be restarting) first. No time limit after
    /// that (closing the sheet cancels). Returns the status in which Phonepilot sees it online.
    private func waitOnline(_ clicker: RigStatus.Clicker) async throws -> RigStatus {
        if clicker.fw != nil {
            phase = .preparing("Waiting for \(clicker.name) to come online…")
            let s = try await waitServer(timeout: timing.mouseMode) { $0.bridge.online || $0.clicker == nil }
            if s.bridge.online, s.clicker != nil { return s }
        }
        log.notice("the Clicker isn't online and this path can't give it Wi-Fi: waiting for it to be set up on the computer")
        phase = .waitingOnline(clicker.fw == nil ? AttachRoute.oldFirmwareText : Self.offlineText)
        say(.clickerOnline, .active, "Waiting for the Phonepilot Keyboard to come online")
        while true {
            try Task.checkCancellation()
            if let s = try? await apiCall("status", quiet: true, { () async throws(AppApiError) in try await server.status() }) {
                if s.clicker == nil { try fail(.clickerOnline, "The Phonepilot Keyboard was detached from this phone.") }
                if s.bridge.online {
                    log.notice("the Clicker is online: \(s.logLine, privacy: .public)")
                    say(.clickerOnline, .done)
                    return s
                }
            }
            try await clock.sleep(for: timing.poll)
        }
    }

    /// Settings → Bluetooth → tap the Clicker; done when the server sees it connected to this iPhone. No time limit:
    /// the person may take a while in Settings (closing the sheet cancels).
    private func settingsStep(_ clicker: RigStatus.Clicker) async throws {
        let bt = ClickerFirmware.bluetoothName(displayName: clicker.name, fw: clicker.fw)
        phase = .settings(bluetoothName: bt)
        say(.clickerConnected, .active, "Settings → Bluetooth → \(bt ?? ClickerFirmware.bluetoothNameFallback)")
        while true {
            try Task.checkCancellation()
            if let s = try? await apiCall("status", quiet: true, { () async throws(AppApiError) in try await server.status() }) {
                if s.me?.clickerConnected == true { say(.clickerConnected, .done); return }
                if s.clicker == nil { try fail(.clickerConnected, "The Phonepilot Keyboard was detached from this phone.") }
                if let other = s.servedElsewhere {
                    try fail(.clickerConnected, "The Phonepilot Keyboard moved to \(other.name). Tap Use it here, then try again.")
                }
            }
            try await clock.sleep(for: timing.poll)
        }
    }

    // MARK: Test tap

    private func testTap() async throws {
        if !prompts.assistiveTouchOn {
            log.notice("test tap waits for AssistiveTouch")
            say(.testTap, .active, "Waiting for AssistiveTouch")
            phase = .needsAssistiveTouch
            guard await prompts.waitForAssistiveTouch() else {
                try failTap("Turn on AssistiveTouch, then try the tap again.")
            }
            log.notice("AssistiveTouch on: test tap")
        }
        say(.testTap, .active)
        phase = .testTap
        await prompts.showTestTarget()
        let ack: DeviceAck
        do {
            ack = try await apiCall("test-tap") { () async throws(AppApiError) in
                try await server.testTap(x: Self.tapPoint.x, y: Self.tapPoint.y)
            }
        } catch {
            try failTap(error.message)
        }
        log.notice("test tap ack: ok=\(ack.ok, privacy: .public) err=\(ack.err ?? "nil", privacy: .public) \(ack.durMs) ms")
        guard ack.ok else {
            try failTap(ack.err == "ble_disconnected"
                ? "The Phonepilot Keyboard isn't connected to this iPhone. Check Bluetooth, then try the tap again."
                : "The test tap didn't land. Try again.")
        }
        guard await prompts.tapLanded(within: timing.tapLanded) else {
            try failTap("The tap didn't reach the screen. Check that AssistiveTouch is on, then try again.")
        }
        say(.testTap, .done, "Tapped")
        phase = .done
    }

    private func failTap(_ message: String) throws -> Never {
        say(.testTap, .failed, message)
        throw Stop(phase: .failed(AttachFailure(message: message, atTestTap: true)), reported: true)
    }

    // MARK: Helpers

    /// Serving this phone, online, in iPhone (mouse) mode.
    static func servesHereAsMouse(_ s: RigStatus) -> Bool {
        s.bridge.online && s.bridge.mode == ClickerCard.mouseMode && (s.me?.active ?? false)
    }

    /// One setup-progress report: logged, remembered as the step being worked on, handed to the server's queue.
    private func say(_ step: SetupStep, _ state: SetupStepState, _ detail: String? = nil) {
        current = step
        let r = SetupReport(step, state, detail: detail)
        if state == .failed {
            log.error("report \(r.logLine, privacy: .public)")
        } else {
            log.notice("report \(r.logLine, privacy: .public)")
        }
        report(step, state, detail)
    }

    private func fail(_ step: SetupStep, _ message: String) throws -> Never {
        say(step, .failed, message)
        throw Stop(phase: .failed(AttachFailure(message: message)), reported: true)
    }

    /// A server call, logged with its result or error code.
    private func apiCall<T>(_ name: String, quiet: Bool = false, _ op: () async throws(AppApiError) -> T) async throws(AppApiError) -> T {
        let api = Log.api
        do {
            let v = try await op()
            // Only shapes known to hold no secrets are spelled out (a new Clicker's response carries its bridge token).
            let line: String = switch v {
            case let s as RigStatus: s.logLine
            case let a as DeviceAck: "ack ok=\(a.ok) err=\(a.err ?? "-") \(a.durMs) ms"
            default: "\(T.self)"
            }
            if quiet { api.debug("\(name, privacy: .public) ok: \(line, privacy: .public)") }
            else { api.notice("\(name, privacy: .public) ok: \(line, privacy: .public)") }
            return v
        } catch {
            api.error("\(name, privacy: .public) failed: code=\(error.code, privacy: .public) status=\(error.status ?? 0) detail=\(error.detail ?? "", privacy: .public)")
            throw error
        }
    }

    private func fetchStatus() async throws -> RigStatus {
        do { return try await apiCall("status") { () async throws(AppApiError) in try await server.status() } } catch {
            throw Stop(phase: .failed(AttachFailure(message: error.message)))
        }
    }

    private func serveThisPhone() async throws -> RigStatus {
        do { return try await apiCall("use-clicker") { () async throws(AppApiError) in try await server.useClicker() } } catch {
            throw Stop(phase: .failed(AttachFailure(message: error.message)))
        }
    }

    private func createClicker() async throws -> AppNewClickerResponse {
        do {
            let r = try await apiCall("clickers", quiet: true) { () async throws(AppApiError) in try await server.newClicker() }
            Log.api.notice("clickers ok: new Clicker \(r.clickerId, privacy: .public) (bridge token not logged)")
            return r
        } catch {
            throw Stop(phase: .failed(AttachFailure(message: error.message)))
        }
    }

    /// Polls `/app/status` until `until` holds (returns that status) or `timeout` passes (returns the last one).
    @discardableResult
    private func waitServer(timeout: Duration, _ until: (RigStatus) -> Bool) async throws -> RigStatus {
        let deadline = clock.now + timeout
        var last = try await fetchStatus()
        while !until(last) {
            guard clock.now < deadline else {
                log.notice("waited \(String(describing: timeout), privacy: .public) on the server; last: \(last.logLine, privacy: .public)")
                return last
            }
            try await clock.sleep(for: timing.poll)
            if let s = try? await apiCall("status", quiet: true, { () async throws(AppApiError) in try await server.status() }) { last = s }
        }
        return last
    }

    /// Server settings for `set_server` (the token is never logged).
    struct ServerSettings {
        let origin: String
        let clickerId: String
        let token: String
    }

    /// Whether Phonepilot sees `clicker` online now (`s`: a fresh status; nil when it couldn't be read).
    static func isOnline(_ clicker: RigStatus.Clicker, _ s: RigStatus?) -> Bool {
        guard let s, s.clicker?.id == clicker.id else { return false }
        return s.bridge.online
    }

    /// A fresh key for `clickerId`, the Clicker attached to this phone (the old key stops working).
    private func renewKey(_ clickerId: String) async throws -> ServerSettings {
        do {
            let r = try await apiCall("bridge-token", quiet: true) { () async throws(AppApiError) in try await server.bridgeToken() }
            Log.api.notice("bridge-token ok: a fresh key for \(clickerId, privacy: .public) (not logged)")
            return ServerSettings(origin: server.setupOrigin, clickerId: clickerId, token: r.bridgeToken)
        } catch {
            try fail(.clickerOnline, error.message)
        }
    }

    private func sendServer(_ link: ClickerSetupLink, _ s: ServerSettings) async throws {
        log.notice("set_server rigId=\(s.clickerId, privacy: .public) origin=\(s.origin, privacy: .public)")
        try await send(link, .setServer(origin: s.origin, rigId: s.clickerId, bridgeToken: s.token))
    }

    private func connect() async throws -> ClickerSetupLink {
        log.notice("connecting to the picked Clicker over Bluetooth")
        do {
            let link = try await picker.connectPicked()
            log.notice("connected: setup service ready")
            return link
        } catch {
            log.error("connect failed: \(String(describing: error), privacy: .public)")
            let text: String = switch error {
            case .timeout: "Bluetooth connection timed out. Keep the Phonepilot Keyboard close to this iPhone and try again."
            case .disconnected: "The Phonepilot Keyboard disconnected while attaching. Keep it close to this iPhone and try again."
            case .rejected: "Attaching over Bluetooth didn't finish. Keep the Phonepilot Keyboard close and try again."
            case .failed(let m): m
            }
            try fail(.clickerConnected, text)
        }
    }

    private func claim(_ link: ClickerSetupLink, phoneId: String?) async throws {
        guard let phoneId else {
            log.notice("claim skipped: this phone's id is unknown")
            return
        }
        do {
            try await link.send(.claim(phoneId: phoneId))
            log.notice("claim \(phoneId, privacy: .public): ok")
        } catch .rejected {
            // Older firmware: no claim; the server's select_phone does without it.
            log.notice("claim \(phoneId, privacy: .public): rejected (firmware before 0.3.0), carrying on")
        } catch {
            log.error("claim \(phoneId, privacy: .public): \(String(describing: error), privacy: .public)")
            try fail(.clickerConnected, Self.linkText(error))
        }
    }

    private func read(_ link: ClickerSetupLink) async throws -> SetupStatus {
        do {
            let s = try await link.readStatus()
            log.notice("status read: \(s.logLine, privacy: .public)")
            return s
        } catch {
            log.error("status read: \(String(describing: error), privacy: .public)")
            try fail(.clickerConnected, Self.linkText(error))
        }
    }

    private func send(_ link: ClickerSetupLink, _ cmd: SetupCommand) async throws {
        var step = SetupStep.clickerWifi
        if case .setServer = cmd { step = .clickerOnline }
        do { try await link.send(cmd) } catch {
            log.error("send \(cmd.op, privacy: .public): \(String(describing: error), privacy: .public)")
            try fail(step, Self.linkText(error))
        }
    }

    static func linkText(_ e: SetupLinkError) -> String {
        switch e {
        case .disconnected: "The Phonepilot Keyboard disconnected. Keep it close to this iPhone and try again."
        case .timeout: "The Phonepilot Keyboard didn't answer. Keep it close to this iPhone and try again."
        case .rejected: "The Phonepilot Keyboard refused that. Update it, then try again."
        case .failed(let m): m
        }
    }
}

// MARK: - Log lines (no secrets)

extension SetupStatus {
    /// Everything the Clicker said about itself, for the log.
    public var logLine: String {
        "fw=\(fw) mode=\(mode) wifi=\(wifi) ssid=\(ssid ?? "-") server=\(server) rigId=\(rigId ?? "-") phoneId=\(phoneId ?? "-") "
            + "bleConnected=\(bleConnected) err=\(err ?? "-")"
    }
}

extension RigStatus {
    /// What the flow reads from `/app/status`, for the log.
    public var logLine: String {
        let c = clicker.map { "\($0.id) fw=\($0.fw ?? "-") iosAttach=\($0.features.iosAttach)" } ?? "none"
        let m = me.map { "active=\($0.active) attach=\($0.attach ?? "-") connected=\($0.clickerConnected ?? false)" } ?? "-"
        return "you=\(you ?? "-") clicker=\(c) bridge(online=\(bridge.online) mode=\(bridge.mode ?? "-") ble=\(bridge.bleConnected)) "
            + "me(\(m)) servedElsewhere=\(servedElsewhere?.id ?? "-")"
    }
}

extension SetupCommand {
    /// The command's op only (never its values: passwords and tokens stay out of the log).
    public var op: String {
        switch self {
        case .scanWifi: "scan_wifi"
        case .setWifi: "set_wifi"
        case .setServer: "set_server"
        case .reboot: "reboot"
        case .forget: "forget"
        case .claim: "claim"
        }
    }
}
