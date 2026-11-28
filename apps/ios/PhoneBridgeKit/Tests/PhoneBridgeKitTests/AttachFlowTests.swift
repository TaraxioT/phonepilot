import XCTest
@testable import PhoneBridgeKit

// MARK: - Fakes

/// `/app/*` with a scripted status: `statuses` are served in order, the last one repeats.
final class FakeServer: AttachServer, @unchecked Sendable {
    private let lock = NSLock()
    private var statuses: [RigStatus]
    var calls: [String] { lock.withLock { log } }
    private var log: [String] = []
    var attachResult: Result<RigStatus, AppApiError>?
    var useResult: Result<RigStatus, AppApiError>?
    var newClickerResult: Result<AppNewClickerResponse, AppApiError> = .success(
        AppNewClickerResponse(clickerId: "rig_new", bridgeToken: "bt_new", origin: "https://phonepilot.example.com"))
    var acks: [Result<DeviceAck, AppApiError>] = [.success(DeviceAck(id: "a1", ok: true, durMs: 80))]
    /// Statuses to switch to after a call ("use-clicker" → […]).
    var after: [String: [RigStatus]] = [:]

    init(_ statuses: [RigStatus]) { self.statuses = statuses }

    private func record(_ call: String) {
        lock.withLock {
            log.append(call)
            if let next = after.removeValue(forKey: call) { statuses = next }
        }
    }

    private func current() -> RigStatus {
        lock.withLock { statuses.count > 1 ? statuses.removeFirst() : statuses[0] }
    }

    /// When set, every status call fails with it.
    var statusError: AppApiError?

    func status() async throws(AppApiError) -> RigStatus {
        record("status")
        if let statusError { throw statusError }
        return current()
    }
    func attach(clickerId: String) async throws(AppApiError) -> RigStatus {
        record("attach \(clickerId)")
        if let r = attachResult { return try r.get() }
        return current()
    }
    func newClicker() async throws(AppApiError) -> AppNewClickerResponse { record("clickers"); return try newClickerResult.get() }
    /// Fresh keys, in order (the last one repeats).
    var bridgeTokens: [Result<AppBridgeTokenResponse, AppApiError>] = [.success(AppBridgeTokenResponse(bridgeToken: "bt_fresh"))]
    func bridgeToken() async throws(AppApiError) -> AppBridgeTokenResponse {
        record("bridge-token")
        let r = lock.withLock { bridgeTokens.count > 1 ? bridgeTokens.removeFirst() : bridgeTokens[0] }
        return try r.get()
    }
    let setupOrigin = "https://phonepilot.example.com"
    func useClicker() async throws(AppApiError) -> RigStatus {
        record("use-clicker")
        if let r = useResult { return try r.get() }
        return current()
    }
    func testTap(x: Double, y: Double) async throws(AppApiError) -> DeviceAck {
        record("test-tap \(x),\(y)")
        let r: Result<DeviceAck, AppApiError> = lock.withLock { acks.count > 1 ? acks.removeFirst() : acks[0] }
        return try r.get()
    }
}

@MainActor final class FakeLink: ClickerSetupLink {
    var status: SetupStatus
    /// Answers to waitStatus, in order; .failure(.timeout) when empty.
    var waits: [Result<SetupStatus, SetupLinkError>] = []
    var networks: [WifiNetwork] = [WifiNetwork(ssid: "HomeNet", rssi: -48, secure: true), WifiNetwork(ssid: "Cafe Guest", rssi: -80, secure: false)]
    var rejectClaim = false
    var claimError: SetupLinkError?
    var readError: SetupLinkError?
    private(set) var sent: [SetupCommand] = []
    private(set) var closed = false

    init(_ status: SetupStatus) { self.status = status }

    func send(_ command: SetupCommand) async throws(SetupLinkError) {
        sent.append(command)
        if case .claim = command, rejectClaim { throw .rejected }
        if case .claim = command, let claimError { throw claimError }
    }
    func readStatus() async throws(SetupLinkError) -> SetupStatus {
        if let readError { throw readError }
        return status
    }
    func scanWifi() async throws(SetupLinkError) -> [WifiNetwork] { networks }
    func waitStatus(timeout: Duration, until: @escaping (SetupStatus) -> Bool) async throws(SetupLinkError) -> SetupStatus {
        while !waits.isEmpty {
            switch waits.removeFirst() {
            case .success(let s): if until(s) { return s }
            case .failure(let e): throw e
            }
        }
        throw .timeout
    }
    func close() { closed = true }
}

@MainActor final class FakePicker: AccessoryPicking {
    var results: [PickResult]
    var links: [FakeLink]
    var connectError: SetupLinkError = .disconnected
    private(set) var picks = 0
    init(_ results: [PickResult], links: [FakeLink] = []) { self.results = results; self.links = links }
    func pick(timeout: Duration) async -> PickResult {
        picks += 1
        return results.isEmpty ? .notFound : results.removeFirst()
    }
    func connectPicked() async throws(SetupLinkError) -> ClickerSetupLink {
        guard !links.isEmpty else { throw connectError }
        return links.removeFirst()
    }
}

@MainActor final class FakePrompts: AttachPrompts {
    var wifiAnswers: [WifiAnswer] = []
    private(set) var wifiPrompts: [WifiPrompt] = []
    var confirmMouse = true
    var landed: [Bool] = [true]
    var ssid: String?
    private(set) var targetsShown = 0
    func wifi(_ prompt: WifiPrompt) async -> WifiAnswer {
        wifiPrompts.append(prompt)
        return wifiAnswers.isEmpty ? .cancel : wifiAnswers.removeFirst()
    }
    func confirmMousePick() async -> Bool { confirmMouse }
    func showTestTarget() async { targetsShown += 1 }
    func tapLanded(within timeout: Duration) async -> Bool { landed.count > 1 ? landed.removeFirst() : landed[0] }
    func phoneSSID() async -> String? { ssid }
    var assistiveOn = true
    /// What waitForAssistiveTouch answers (false: the sheet was closed while waiting).
    var assistiveTurnsOn = true
    private(set) var assistiveWaits = 0
    var assistiveTouchOn: Bool { assistiveOn }
    func waitForAssistiveTouch() async -> Bool {
        assistiveWaits += 1
        if assistiveTurnsOn { assistiveOn = true }
        return assistiveTurnsOn
    }
}

/// Virtual time: sleeping only moves the clock.
final class FakeClock: AttachClock, @unchecked Sendable {
    private let lock = NSLock()
    private var t = ContinuousClock.now
    var now: ContinuousClock.Instant { lock.withLock { t } }
    func sleep(for d: Duration) async throws {
        try Task.checkCancellation()
        lock.withLock { t = t.advanced(by: d) }
        await Task.yield()
    }
}

// MARK: - Tests

@MainActor final class AttachFlowTests: XCTestCase {
    private var reports: [SetupReport] = []
    private var phases: [AttachPhase] = []

    private func flow(_ server: FakeServer, _ picker: FakePicker, _ prompts: FakePrompts = FakePrompts()) -> AttachFlow {
        reports = []; phases = []
        let f = AttachFlow(server: server, picker: picker, prompts: prompts, clock: FakeClock()) { [unowned self] step, state, detail in
            reports.append(SetupReport(step, state, detail: detail))
        }
        f.onPhase = { [unowned self] in phases.append($0) }
        return f
    }

    private func states(_ step: SetupStep) -> [SetupStepState] { reports.filter { $0.step == step }.map(\.state) }

    private func setup(rig: String? = "rig_01", wifi: String = "connected", server: String = "online", mode: String = "abs_mouse") -> SetupStatus {
        SetupStatus(fw: "0.3.0", mode: mode, wifi: wifi, ssid: wifi == "connected" ? "HomeNet" : nil, server: server, rigId: rig, bleConnected: true)
    }

    // MARK: Route (firmware and iOS gating)

    func testRouteGating() {
        let clicker = Status.clicker
        XCTAssertEqual(AttachRoute.decide(Status.hub(), accessorySetupAvailable: true), .accessorySetup(known: clicker, useHere: false))
        XCTAssertEqual(AttachRoute.decide(Status.hub(active: "ph_a"), accessorySetupAvailable: true), .accessorySetup(known: clicker, useHere: true))
        XCTAssertEqual(AttachRoute.decide(Status.hub(), accessorySetupAvailable: false), .guided(clicker: clicker, useHere: false))
        XCTAssertEqual(AttachRoute.decide(Status.hub(clicker: Status.oldClicker, active: "ph_a"), accessorySetupAvailable: true),
                       .guided(clicker: Status.oldClicker, useHere: true))
        XCTAssertEqual(AttachRoute.decide(Status.alone(), accessorySetupAvailable: true), .accessorySetup(known: nil, useHere: false))
        XCTAssertEqual(AttachRoute.decide(Status.alone(), accessorySetupAvailable: false), .unavailable(AttachRoute.oldIOSText))
        // Created on the computer and never online: the picker can give it Wi-Fi; without one, wait for the computer.
        let neverOnline = RigStatus.Clicker(id: "rig_02", name: "Clicker", fw: nil, features: .none)
        XCTAssertEqual(AttachRoute.decide(Status.hub(clicker: neverOnline, online: false), accessorySetupAvailable: true),
                       .accessorySetup(known: neverOnline, useHere: false))
        XCTAssertEqual(AttachRoute.decide(Status.hub(clicker: neverOnline, online: false, active: "ph_a"), accessorySetupAvailable: false),
                       .guided(clicker: neverOnline, useHere: false))
    }

    // MARK: AccessorySetupKit

    func testAlreadyOnlineClickerOfThisPhoneNeedsBluetoothOnly() async {
        let server = FakeServer([Status.hub(), Status.hub(), Status.hub(connected: true)])
        let link = FakeLink(setup())
        let f = flow(server, FakePicker([.picked(name: "Clicker")], links: [link]))
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
        XCTAssertEqual(link.sent, [.claim(phoneId: "ph_i")])
        XCTAssertTrue(link.closed)
        XCTAssertFalse(server.calls.contains { $0.hasPrefix("attach") || $0 == "clickers" || $0 == "use-clicker" })
        XCTAssertTrue(server.calls.contains("test-tap 0.5,0.5"))
        XCTAssertEqual(states(.clickerFound), [.active, .active, .done], "getting it ready, then the picker")
        XCTAssertEqual(reports.first { $0.step == .clickerFound }?.detail, "Getting Clicker F429 ready for this iPhone")
        XCTAssertEqual(states(.clickerWifi), [.skipped])
        XCTAssertEqual(states(.clickerOnline), [.done])
        XCTAssertEqual(states(.clickerConnected), [.active, .done])
        XCTAssertEqual(states(.testTap), [.active, .done])
        XCTAssertEqual(phases.first, .preparing("Getting Clicker F429 ready for this iPhone…"))
        XCTAssertTrue(phases.contains(.picking))
        XCTAssertTrue(phases.contains(.waitingConnected))
    }

    func testUseItHereBeforeThePickerWhenTheClickerServesAnotherPhone() async {
        let server = FakeServer([Status.hub(mode: "touch", active: "ph_a")])
        server.after["use-clicker"] = [Status.hub(mode: "touch"), Status.hub(), Status.hub(connected: true)]
        let f = flow(server, FakePicker([.picked(name: "Clicker")], links: [FakeLink(setup())]))
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
        XCTAssertEqual(server.calls.prefix(2), ["status", "use-clicker"])
        // The picker opened only after the Clicker was this iPhone's mouse.
        XCTAssertLessThan(server.calls.firstIndex(of: "use-clicker")!, server.calls.lastIndex(of: "status")!)
    }

    func testBrandNewClickerGetsWifiServerAndIsPickedAgainAsAMouse() async {
        let server = FakeServer([Status.alone()])
        server.after["clickers"] = [Status.hub(clicker: RigStatus.Clicker(id: "rig_new", name: "Clicker 9A0B", fw: "0.3.0",
                                                                           features: .init(selectPhone: true, ui: true, iosAttach: true)),
                                               mode: "touch", attach: "pending")]
        let first = FakeLink(setup(rig: nil, wifi: "unset", server: "unset", mode: "touch"))
        first.waits = [.success(setup(rig: nil, wifi: "connecting", server: "unset", mode: "touch")),
                       .success(setup(rig: nil, wifi: "connected", server: "unset", mode: "touch")),
                       .success(setup(rig: "rig_new", wifi: "connected", server: "connecting", mode: "touch")),
                       .success(setup(rig: "rig_new", wifi: "connected", server: "online", mode: "touch"))]
        let mouse = FakeLink(setup(rig: "rig_new", mode: "abs_mouse"))
        let prompts = FakePrompts()
        prompts.wifiAnswers = [.join(ssid: "HomeNet", password: "correct horse battery")]
        prompts.ssid = "HomeNet"
        let picker = FakePicker([.picked(name: "Clicker"), .picked(name: "Clicker")], links: [first, mouse])
        let f = flow(server, picker, prompts)
        // Once online the server switches it to this iPhone's mode; then iOS connects the mouse.
        server.after["status"] = nil
        let mouseHub = Status.hub(clicker: RigStatus.Clicker(id: "rig_new", name: "Clicker 9A0B", fw: "0.3.0",
                                                             features: .init(selectPhone: true, ui: true, iosAttach: true)), attach: "pending")
        server.after["clickers"]!.append(mouseHub)
        server.after["clickers"]!.append(Status.hub(clicker: mouseHub.clicker, connected: true))
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
        XCTAssertEqual(first.sent, [.claim(phoneId: "ph_i"), .setWifi(ssid: "HomeNet", password: "correct horse battery"),
                                    .setServer(origin: "https://phonepilot.example.com", rigId: "rig_new", bridgeToken: "bt_new")])
        XCTAssertEqual(mouse.sent, [.claim(phoneId: "ph_i")])
        XCTAssertEqual(picker.picks, 2)
        XCTAssertEqual(prompts.wifiPrompts.first?.preselected, "HomeNet")
        XCTAssertTrue(server.calls.contains("clickers"))
        XCTAssertEqual(states(.clickerWifi), [.active, .done])
        XCTAssertEqual(reports.first { $0.step == .clickerWifi && $0.state == .done }?.detail, "HomeNet")
        XCTAssertEqual(states(.clickerOnline), [.active, .done])
        XCTAssertTrue(phases.contains(.pickMouse))
        XCTAssertTrue(phases.contains(.joiningWifi("HomeNet")))
        XCTAssertTrue(phases.contains(.goingOnline))
    }

    func testWrongWifiPasswordAsksAgainWithTheReason() async {
        let server = FakeServer([Status.hub(), Status.hub(), Status.hub(connected: true)])
        let link = FakeLink(setup(wifi: "failed", server: "connecting"))
        link.waits = [.success(setup(wifi: "failed", server: "connecting").with(err: "wrong_password")),
                      .success(setup(wifi: "connected", server: "connecting")),
                      .success(setup(wifi: "connected", server: "online"))]
        let prompts = FakePrompts()
        prompts.wifiAnswers = [.join(ssid: "HomeNet", password: "nope"), .join(ssid: "HomeNet", password: "right")]
        let f = flow(server, FakePicker([.picked(name: "Clicker")], links: [link]), prompts)
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
        XCTAssertEqual(prompts.wifiPrompts.map(\.error), [nil, "Wrong Wi-Fi password. Check it and try again."])
        XCTAssertEqual(states(.clickerWifi), [.active, .failed, .done])
        XCTAssertFalse(link.sent.contains { if case .setServer = $0 { true } else { false } }, "an attached Clicker keeps its server settings")
    }

    func testCancellingWifiCancels() async {
        let server = FakeServer([Status.hub()])
        let f = flow(server, FakePicker([.picked(name: "Clicker")], links: [FakeLink(setup(wifi: "unset", server: "unset"))]))
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .cancelled)
        XCTAssertEqual(states(.clickerWifi), [.active, .failed])
        XCTAssertNil(f.wifiPrompt)
    }

    func testAClickerOnlineInTheAccountIsAttachedWithoutWifi() async {
        let server = FakeServer([Status.alone()])
        server.after["attach rig_09"] = [Status.hub(connected: true)]
        let f = flow(server, FakePicker([.picked(name: "Clicker")], links: [FakeLink(setup(rig: "rig_09"))]))
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
        XCTAssertTrue(server.calls.contains("attach rig_09"))
        XCTAssertFalse(server.calls.contains("clickers"))
        XCTAssertEqual(states(.clickerWifi), [.skipped])
    }

    func testAClickerFromAnotherAccountBecomesANewOne() async {
        let server = FakeServer([Status.alone()])
        server.attachResult = .failure(AppApiError(code: "not_found", status: 404, detail: "Clicker"))
        server.after["clickers"] = [Status.hub(connected: true)]
        let link = FakeLink(setup(rig: "rig_x", server: "auth_failed"))
        link.waits = [.success(setup(rig: "rig_new", server: "online"))]
        let f = flow(server, FakePicker([.picked(name: "Clicker")], links: [link]))
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
        XCTAssertEqual(link.sent.last, .setServer(origin: "https://phonepilot.example.com", rigId: "rig_new", bridgeToken: "bt_new"))
        XCTAssertEqual(states(.clickerWifi), [.skipped])
    }

    func testClickerThatCannotReachTheServerFails() async {
        let server = FakeServer([Status.alone()])
        let link = FakeLink(setup(rig: nil, server: "unset"))
        link.waits = [.success(setup(rig: "rig_new", server: "unreachable").with(err: "dns"))]
        let f = flow(server, FakePicker([.picked(name: "Clicker")], links: [link]))
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .failed(AttachFailure(message: "The Phonepilot Keyboard can't find Phonepilot on this Wi-Fi. Check the network's internet connection.")))
        XCTAssertEqual(states(.clickerOnline), [.active, .failed])

        let quiet = FakeLink(setup(rig: nil, server: "unset"))
        let g = flow(FakeServer([Status.alone()]), FakePicker([.picked(name: "Clicker")], links: [quiet]))
        await g.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(g.phase, .failed(AttachFailure(message: "The Phonepilot Keyboard can't reach Phonepilot. Check the Wi-Fi.")))
    }

    func testOlderFirmwareRejectingClaimIsFine() async {
        let link = FakeLink(setup())
        link.rejectClaim = true
        let f = flow(FakeServer([Status.hub(), Status.hub(connected: true)]), FakePicker([.picked(name: "Clicker")], links: [link]))
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
    }

    func testBluetoothFailuresSayWhatToDo() async {
        let f = flow(FakeServer([Status.hub()]), FakePicker([.picked(name: "Clicker")], links: []))
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .failed(AttachFailure(message: "The Phonepilot Keyboard disconnected while attaching. Keep it close to this iPhone and try again.")))
        XCTAssertEqual(states(.clickerConnected), [.active, .failed])

        let broken = FakeLink(setup())
        broken.readError = .disconnected
        let g = flow(FakeServer([Status.hub()]), FakePicker([.picked(name: "Clicker")], links: [broken]))
        await g.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(g.phase, .failed(AttachFailure(message: "The Phonepilot Keyboard disconnected. Keep it close to this iPhone and try again.")))
    }

    func testPickerFindsNothingFallsBackToSettingsWhenTheClickerIsKnown() async {
        let server = FakeServer([Status.hub(), Status.hub(), Status.hub(), Status.hub(), Status.hub(connected: true)])
        let f = flow(server, FakePicker([.notFound]))
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
        XCTAssertTrue(phases.contains(.settings(bluetoothName: "Clicker-F429-A")))
        XCTAssertEqual(states(.clickerFound), [.active, .active, .failed])
        XCTAssertEqual(reports.first { $0.step == .clickerConnected }?.detail, "Settings → Bluetooth → Clicker-F429-A")
    }

    func testPickerFindsNothingAndNoClickerIsKnown() async {
        let f = flow(FakeServer([Status.alone()]), FakePicker([.notFound]))
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .notFound)
        XCTAssertEqual(AttachRoute.noClickerText,
                       "Press the Phonepilot Keyboard's button once to enter pairing mode, then try again — or on the computer, select this phone, then Attach Phonepilot Keyboard.")
        XCTAssertEqual(reports.last, SetupReport(.clickerFound, .failed, detail: "No Phonepilot Keyboard found nearby. \(AttachRoute.noClickerText)"))
    }

    func testPickerClosedWithNoClickerKnownSaysHowToPair() async {
        let server = FakeServer([Status.alone()])
        let f = flow(server, FakePicker([.cancelled]))
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .notFound, "the sheet shows how to put the Clicker in pairing mode")
        XCTAssertEqual(server.calls, ["status"])
        XCTAssertEqual(reports.last, SetupReport(.clickerFound, .failed, detail: "Picker closed without a Phonepilot Keyboard. \(AttachRoute.noClickerText)"))
    }

    func testPickerFailingWithNoClickerKnownSaysHowToPair() async {
        let f = flow(FakeServer([Status.alone()]), FakePicker([.failed("Attaching over Bluetooth didn't finish. Keep the Phonepilot Keyboard close and try again.")]))
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .failed(AttachFailure(message: AttachRoute.noClickerText)))
        XCTAssertEqual(reports.last, SetupReport(.clickerFound, .failed, detail: "Adding the Phonepilot Keyboard failed. \(AttachRoute.noClickerText)"))
        // Every one of these details fits the server's 200 characters whole.
        for d in ["No Clicker found nearby. ", "Picker closed without a Phonepilot Keyboard. ", "Adding the Phonepilot Keyboard failed. "] {
            XCTAssertLessThanOrEqual((d + AttachRoute.noClickerText).count, SetupReport.maxDetail)
        }
    }

    func testCancelledPickerWithAKnownClicker() async {
        let server = FakeServer([Status.hub()])
        let f = flow(server, FakePicker([.cancelled]))
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .cancelled)
        XCTAssertEqual(reports.last, SetupReport(.clickerFound, .failed, detail: "Cancelled on the phone."))
    }

    func testMouseNotConnectingInTimeFallsBackToSettings() async {
        let server = FakeServer([Status.hub()])
        let f = flow(server, FakePicker([.picked(name: "Clicker")], links: [FakeLink(setup())]))
        let task = Task { await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true) }
        for _ in 0..<500 where !phases.contains(.settings(bluetoothName: "Clicker-F429-A")) { await Task.yield() }
        XCTAssertTrue(phases.contains(.settings(bluetoothName: "Clicker-F429-A")))
        server.after["status"] = nil
        task.cancel()
        await task.value
        XCTAssertEqual(f.phase, .cancelled, "closing the sheet ends the wait")
    }

    // MARK: Guided Settings step

    func testGuidedStepWithOlderFirmware() async {
        let old = Status.oldClicker
        let server = FakeServer([Status.hub(clicker: old, mode: "touch", active: "ph_a")])
        server.after["use-clicker"] = [Status.hub(clicker: old, mode: "touch"), Status.hub(clicker: old), Status.hub(clicker: old),
                                       Status.hub(clicker: old, connected: true)]
        let f = flow(server, FakePicker([]))
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
        XCTAssertTrue(phases.contains(.settings(bluetoothName: "PhoneBridge-F429-A")))
        XCTAssertEqual(server.calls.filter { $0 == "use-clicker" }.count, 1)
        XCTAssertEqual(states(.clickerConnected), [.active, .done])
    }

    func testGuidedStepWhenTheClickerMovesAway() async {
        let server = FakeServer([Status.hub(), Status.hub(), Status.hub(active: "ph_a")])
        let f = flow(server, FakePicker([]))
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: false)
        XCTAssertEqual(f.phase, .failed(AttachFailure(message: "The Phonepilot Keyboard moved to iQOO. Tap Use it here, then try again.")))
    }

    func testBrandNewOnOlderIPhoneIsUnavailable() async {
        let f = flow(FakeServer([Status.alone()]), FakePicker([]))
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: false)
        XCTAssertEqual(f.phase, .unavailable(
            "Update this iPhone to iOS 18.4 to set up a new Phonepilot Keyboard here, or set it up on the computer: plug it in with a USB cable, open Phonepilot and choose Attach Phonepilot Keyboard."))
    }

    // MARK: Started from the computer

    func testFinishWhenAlreadyConnectedGoesStraightToTheTestTap() async {
        let server = FakeServer([Status.hub(attach: "pending", connected: true)])
        let picker = FakePicker([])
        let f = flow(server, picker)
        await f.run(.finish, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
        XCTAssertEqual(picker.picks, 0)
        XCTAssertEqual(server.calls, ["status", "test-tap 0.5,0.5"])
    }

    func testFinishDoesTheBluetoothPartOnly() async {
        let server = FakeServer([Status.hub(attach: "pending"), Status.hub(attach: "pending"), Status.hub(attach: "pending", connected: true)])
        let link = FakeLink(setup())
        let f = flow(server, FakePicker([.picked(name: "Clicker")], links: [link]))
        await f.run(.finish, phoneId: nil, accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
        XCTAssertEqual(link.sent, [.claim(phoneId: "ph_i")], "the phone id comes from status when the link had none")
        XCTAssertFalse(server.calls.contains { $0.hasPrefix("attach") || $0 == "clickers" })
    }

    // MARK: Failures from the server

    func testBusyClickerRefusesUseItHere() async {
        let server = FakeServer([Status.hub(active: "ph_a", run: "run_1")])
        server.useResult = .failure(AppApiError(code: "busy", status: 409, detail: "A task is using this Phonepilot Keyboard. Stop it or wait for it to finish."))
        let f = flow(server, FakePicker([]))
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .failed(AttachFailure(message: "A task is using this Phonepilot Keyboard. Stop it or wait for it to finish.")))
    }

    func testSameKindOnOldFirmwareShowsTheUpdateLine() async {
        let server = FakeServer([Status.hub(clicker: Status.oldClicker, active: "ph_a", otherPlatform: "ios")])
        server.useResult = .failure(AppApiError(code: "conflict", status: 409,
                                                detail: "Update the Clicker to 0.3.0 to switch between two iPhones (or two Android phones)."))
        let f = flow(server, FakePicker([]))
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .failed(AttachFailure(message: "Update the Clicker to 0.3.0 to switch between two iPhones (or two Android phones).")))
    }

    // MARK: Test tap

    func testTestTapFailuresRetryAndSkip() async {
        let server = FakeServer([Status.hub(connected: true)])
        server.acks = [.success(DeviceAck(id: "a", ok: false, err: "ble_disconnected", durMs: 0)), .success(DeviceAck(id: "b", ok: true, durMs: 70))]
        let prompts = FakePrompts()
        prompts.landed = [false, true]
        let f = flow(server, FakePicker([]), prompts)
        await f.run(.finish, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .failed(AttachFailure(message: "The Phonepilot Keyboard isn't connected to this iPhone. Check Bluetooth, then try the tap again.",
                                                      atTestTap: true)))
        await f.retryTestTap()
        XCTAssertEqual(f.phase, .failed(AttachFailure(message: "The tap didn't reach the screen. Check that AssistiveTouch is on, then try again.",
                                                      atTestTap: true)))
        await f.retryTestTap()
        XCTAssertEqual(f.phase, .done)
        XCTAssertEqual(states(.testTap), [.active, .failed, .active, .failed, .active, .done])
        XCTAssertEqual(prompts.targetsShown, 3)

        f.skipTestTap()
        XCTAssertEqual(reports.last, SetupReport(.testTap, .skipped, detail: "Not needed"))
    }

    func testTestTapWaitsForAssistiveTouch() async {
        let server = FakeServer([Status.hub(attach: "pending", connected: true)])
        let prompts = FakePrompts()
        prompts.assistiveOn = false
        let f = flow(server, FakePicker([]), prompts)
        await f.run(.finish, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
        XCTAssertEqual(prompts.assistiveWaits, 1)
        XCTAssertEqual(server.calls, ["status", "test-tap 0.5,0.5"])
        XCTAssertEqual(reports.filter { $0.step == .testTap }.map(\.detail), ["Waiting for AssistiveTouch", nil, "Tapped"])
    }

    func testTestTapNotTriedWhenTheSheetClosesWaitingForAssistiveTouch() async {
        let server = FakeServer([Status.hub(attach: "pending", connected: true)])
        let prompts = FakePrompts()
        prompts.assistiveOn = false
        prompts.assistiveTurnsOn = false
        let f = flow(server, FakePicker([]), prompts)
        await f.run(.finish, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .failed(AttachFailure(message: "Turn on AssistiveTouch, then try the tap again.", atTestTap: true)))
        XCTAssertEqual(server.calls, ["status"])
        XCTAssertEqual(prompts.targetsShown, 0)
    }

    func testTestTapRefusedByServer() async {
        let server = FakeServer([Status.hub(connected: true)])
        server.acks = [.failure(AppApiError(code: "needs_clicker", status: 409, detail: "The Clicker is on another phone. Tap Use it here on iPhone first."))]
        let f = flow(server, FakePicker([]))
        await f.run(.finish, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .failed(AttachFailure(message: "The Clicker is on another phone. Tap Use it here on iPhone first.", atTestTap: true)))
    }
}

extension SetupStatus {
    func with(err: String) -> SetupStatus { var s = self; s.err = err; return s }
}
