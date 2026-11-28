import XCTest
@testable import PhoneBridgeKit

/// "Either side" (2026-11-25): a Clicker set up on the computer, or begun there and finished on this iPhone. Finishing
/// on the iPhone gives the Clicker whatever it still lacks; the guided path (no setup service) waits for the computer.
@MainActor final class AttachFlowEitherSideTests: XCTestCase {
    private var reports: [SetupReport] = []
    private var phases: [AttachPhase] = []
    private let origin = "https://esp-auto.mathew.workers.dev"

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
        SetupStatus(fw: "0.3.4", mode: mode, wifi: wifi, ssid: wifi == "connected" ? "HomeNet" : nil, server: server, rigId: rig, bleConnected: true)
    }

    private func setServers(_ link: FakeLink) -> [SetupCommand] { link.sent.filter { if case .setServer = $0 { true } else { false } } }

    /// Created on the computer (POST /api/phones/:phoneId/clickers) and never online: Phonepilot doesn't know its firmware.
    private let neverOnline = RigStatus.Clicker(id: "rig_02", name: "Clicker 9A0B", fw: nil, features: .none)
    /// The same Clicker once it reached Phonepilot.
    private let nowOnline = RigStatus.Clicker(id: "rig_02", name: "Clicker 9A0B", fw: "0.3.4",
                                              features: .init(selectPhone: true, ui: true, iosAttach: true))

    // MARK: Finish on the iPhone, setup service reachable (AccessorySetupKit)

    /// (a) The expected Clicker, online: Bluetooth only, as before.
    func testFinishWithTheExpectedClickerOnlineSkipsWifiAndServer() async {
        let server = FakeServer([Status.hub(attach: "pending"), Status.hub(attach: "pending"), Status.hub(attach: "pending", connected: true)])
        let link = FakeLink(setup())
        let prompts = FakePrompts()
        let f = flow(server, FakePicker([.picked(name: "Clicker")], links: [link]), prompts)
        await f.run(.finish, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
        XCTAssertEqual(link.sent, [.claim(phoneId: "ph_i")])
        XCTAssertFalse(server.calls.contains { $0 == "bridge-token" || $0 == "clickers" || $0.hasPrefix("attach") })
        XCTAssertTrue(prompts.wifiPrompts.isEmpty)
        XCTAssertEqual(reports.filter { $0.step == .clickerWifi }, [SetupReport(.clickerWifi, .skipped, detail: "Not needed")])
        XCTAssertEqual(states(.clickerOnline), [.done])
    }

    /// A Clicker that has just restarted (plugging it in starts it) is still joining the Wi-Fi it already has: wait for
    /// it; no Wi-Fi question and no new key.
    func testFinishWithAClickerStillJoiningItsWifiWaitsInsteadOfAsking() async {
        let server = FakeServer([Status.hub(attach: "pending"), Status.hub(attach: "pending"), Status.hub(attach: "pending", connected: true)])
        let link = FakeLink(setup(wifi: "connecting", server: "connecting"))
        link.waits = [.success(setup(wifi: "connected", server: "connecting")), .success(setup())]
        let prompts = FakePrompts()
        let f = flow(server, FakePicker([.picked(name: "Clicker")], links: [link]), prompts)
        await f.run(.finish, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
        XCTAssertEqual(link.sent, [.claim(phoneId: "ph_i")])
        XCTAssertTrue(prompts.wifiPrompts.isEmpty)
        XCTAssertFalse(server.calls.contains { $0 == "bridge-token" || $0 == "clickers" })
        XCTAssertEqual(states(.clickerOnline).last, .done)
    }

    /// (b) The computer created the Clicker but never set it up: the picked Clicker has no rigId. Wi-Fi, then a fresh
    /// key for the Clicker Phonepilot already attached, and set_server with that Clicker's id.
    func testFinishWithABlankClickerGivesItWifiAndTheExpectedClickersSettings() async {
        let server = FakeServer([Status.hub(clicker: neverOnline, online: false, mode: nil, attach: "pending")])
        // Once it has its settings it comes online in its default mode; Phonepilot switches it to this iPhone.
        server.after["bridge-token"] = [Status.hub(clicker: nowOnline, online: false, mode: nil, attach: "pending"),
                                        Status.hub(clicker: nowOnline, attach: "pending"),
                                        Status.hub(clicker: nowOnline, attach: "pending"),
                                        Status.hub(clicker: nowOnline, attach: "pending", connected: true)]
        let first = FakeLink(setup(rig: nil, wifi: "unset", server: "unset", mode: "touch"))
        first.waits = [.success(setup(rig: nil, wifi: "connected", server: "unset", mode: "touch")),
                       .success(setup(rig: "rig_02", server: "connecting", mode: "touch")),
                       .success(setup(rig: "rig_02", server: "online", mode: "touch"))]
        let mouse = FakeLink(setup(rig: "rig_02"))
        let prompts = FakePrompts()
        prompts.ssid = "HomeNet"
        prompts.wifiAnswers = [.join(ssid: "HomeNet", password: "correct horse battery")]
        let picker = FakePicker([.picked(name: "Clicker"), .picked(name: "Clicker")], links: [first, mouse])
        let f = flow(server, picker, prompts)
        await f.run(.finish, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
        XCTAssertEqual(first.sent, [.claim(phoneId: "ph_i"), .setWifi(ssid: "HomeNet", password: "correct horse battery"),
                                    .setServer(origin: origin, rigId: "rig_02", bridgeToken: "bt_fresh")])
        XCTAssertEqual(server.calls.filter { $0 == "bridge-token" }.count, 1)
        XCTAssertFalse(server.calls.contains("clickers"), "no second Clicker")
        XCTAssertFalse(server.calls.contains { $0.hasPrefix("attach") })
        XCTAssertEqual(prompts.wifiPrompts.count, 1)
        XCTAssertEqual(states(.clickerWifi), [.active, .done])
        XCTAssertEqual(states(.clickerOnline), [.active, .done])
        XCTAssertFalse(reports.contains { $0.state == .skipped })
        XCTAssertEqual(picker.picks, 2, "picked once more as this iPhone's mouse")
        XCTAssertTrue(phases.contains(.goingOnline))
    }

    /// (c) The expected Clicker, on Wi-Fi, but Phonepilot refuses its key: a fresh key, no Wi-Fi.
    func testFinishWithTheExpectedClickerRefusedReKeysItWithoutWifi() async {
        let server = FakeServer([Status.hub(online: false, attach: "pending")])
        server.after["bridge-token"] = [Status.hub(attach: "pending"), Status.hub(attach: "pending", connected: true)]
        let link = FakeLink(setup(server: "auth_failed"))
        // The status read before set_server is stale until it changes.
        link.waits = [.success(setup(server: "auth_failed")), .success(setup(server: "connecting")), .success(setup(server: "online"))]
        let prompts = FakePrompts()
        let f = flow(server, FakePicker([.picked(name: "Clicker")], links: [link]), prompts)
        await f.run(.finish, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
        XCTAssertEqual(link.sent, [.claim(phoneId: "ph_i"), .setServer(origin: origin, rigId: "rig_01", bridgeToken: "bt_fresh")])
        XCTAssertEqual(server.calls.filter { $0 == "bridge-token" }.count, 1)
        XCTAssertTrue(prompts.wifiPrompts.isEmpty)
        XCTAssertEqual(reports.filter { $0.step == .clickerWifi }, [SetupReport(.clickerWifi, .skipped, detail: "Not needed")])
        XCTAssertEqual(states(.clickerOnline), [.active, .done])
    }

    /// The expected Clicker off Wi-Fi with its settings intact: Wi-Fi only, then the wait; a refused key is renewed once.
    func testExpectedClickerOffWifiJoinsAndRenewsARefusedKeyOnce() async {
        let server = FakeServer([Status.hub(online: false, attach: "pending")])
        server.after["bridge-token"] = [Status.hub(attach: "pending"), Status.hub(attach: "pending", connected: true)]
        let link = FakeLink(setup(wifi: "unset", server: "connecting"))
        link.waits = [.success(setup(wifi: "connected", server: "connecting")),
                      .success(setup(server: "auth_failed")),
                      .success(setup(server: "connecting")), .success(setup(server: "online"))]
        let prompts = FakePrompts()
        prompts.wifiAnswers = [.join(ssid: "HomeNet", password: "pw")]
        let f = flow(server, FakePicker([.picked(name: "Clicker")], links: [link]), prompts)
        await f.run(.finish, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
        XCTAssertEqual(setServers(link), [.setServer(origin: origin, rigId: "rig_01", bridgeToken: "bt_fresh")])
        XCTAssertEqual(server.calls.filter { $0 == "bridge-token" }.count, 1)
        XCTAssertEqual(states(.clickerWifi), [.active, .done])
        XCTAssertEqual(states(.clickerOnline), [.active, .done])

        // Refused again after the fresh key: stop, no second renewal.
        let again = FakeServer([Status.hub(online: false, attach: "pending")])
        let link2 = FakeLink(setup(server: "connecting"))
        link2.waits = [.success(setup(server: "auth_failed")), .success(setup(server: "connecting")), .success(setup(server: "auth_failed"))]
        let g = flow(again, FakePicker([.picked(name: "Clicker")], links: [link2]))
        await g.run(.finish, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(g.phase, .failed(AttachFailure(message: "Phonepilot didn't accept the Phonepilot Keyboard. Try attaching it again.")))
        XCTAssertEqual(again.calls.filter { $0 == "bridge-token" }.count, 1)
        XCTAssertEqual(states(.clickerOnline), [.active, .failed])
    }

    /// (d) A Clicker with a different rigId: as before on iPhone, the one picked in the system sheet is attached instead
    /// (iOS already added that accessory); nothing of the expected Clicker's is given to it.
    func testFinishWithADifferentClickerAttachesThePickedOneAsBefore() async {
        let server = FakeServer([Status.hub(attach: "pending")])
        server.after["attach rig_09"] = [Status.hub(clicker: RigStatus.Clicker(id: "rig_09", name: "Clicker 77AA", fw: "0.3.4",
                                                                              features: .init(selectPhone: true, ui: true, iosAttach: true)),
                                                    attach: "pending", connected: true)]
        let link = FakeLink(setup(rig: "rig_09"))
        let f = flow(server, FakePicker([.picked(name: "Clicker")], links: [link]))
        await f.run(.finish, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
        XCTAssertTrue(server.calls.contains("attach rig_09"))
        XCTAssertFalse(server.calls.contains { $0 == "bridge-token" || $0 == "clickers" })
        XCTAssertTrue(setServers(link).isEmpty)
    }

    /// A blank Clicker while Phonepilot sees the expected one online: it can't be that one, so it is a new Clicker.
    func testBlankClickerWhileTheExpectedOneIsOnlineIsANewClicker() async {
        let server = FakeServer([Status.hub(attach: "pending")])
        server.after["clickers"] = [Status.hub(clicker: RigStatus.Clicker(id: "rig_new", name: "Clicker 1C2D", fw: "0.3.4",
                                                                           features: .init(selectPhone: true, ui: true, iosAttach: true)),
                                               connected: true)]
        let link = FakeLink(setup(rig: nil, server: "unset"))
        link.waits = [.success(setup(rig: "rig_new", server: "online"))]
        let f = flow(server, FakePicker([.picked(name: "Clicker")], links: [link]))
        await f.run(.finish, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
        XCTAssertEqual(setServers(link), [.setServer(origin: origin, rigId: "rig_new", bridgeToken: "bt_new")])
        XCTAssertFalse(server.calls.contains("bridge-token"))
    }

    /// (e) No expected Clicker (status shows none): the phone-started path, with the new-Clicker call (which Phonepilot
    /// makes safe to repeat by reusing this phone's never-online Clicker).
    func testFinishWithNoExpectedClickerFallsBackToANewClicker() async {
        let server = FakeServer([Status.alone()])
        server.after["clickers"] = [Status.hub(clicker: nowOnline, connected: true)]
        let link = FakeLink(setup(rig: nil, wifi: "unset", server: "unset"))
        link.waits = [.success(setup(rig: nil, server: "unset")), .success(setup(rig: "rig_new", server: "online"))]
        let prompts = FakePrompts()
        prompts.wifiAnswers = [.join(ssid: "HomeNet", password: "pw")]
        let f = flow(server, FakePicker([.picked(name: "Clicker")], links: [link]), prompts)
        await f.run(.finish, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
        XCTAssertEqual(server.calls.filter { $0 == "clickers" }.count, 1)
        XCTAssertFalse(server.calls.contains("bridge-token"))
        XCTAssertEqual(setServers(link), [.setServer(origin: origin, rigId: "rig_new", bridgeToken: "bt_new")])
        XCTAssertEqual(states(.clickerWifi), [.active, .done])
    }

    // MARK: Started on the phone, Clicker set up on the computer

    /// The computer set the Clicker up over USB and attached it: Attach Clicker on the phone only does Bluetooth.
    func testPhoneStartedAttachOfAClickerTheComputerSetUp() async {
        // Attached to this phone by the computer.
        let server = FakeServer([Status.hub(attach: "pending"), Status.hub(attach: "pending"), Status.hub(attach: "pending", connected: true)])
        let link = FakeLink(setup())
        let f = flow(server, FakePicker([.picked(name: "Clicker")], links: [link]))
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .done)
        XCTAssertEqual(link.sent, [.claim(phoneId: "ph_i")])
        XCTAssertFalse(server.calls.contains { $0 == "bridge-token" || $0 == "clickers" || $0.hasPrefix("attach") })
        XCTAssertEqual(states(.clickerWifi), [.skipped])

        // Set up on the computer for this account but not attached to this phone: attached by its id, no Wi-Fi.
        let alone = FakeServer([Status.alone()])
        alone.after["attach rig_01"] = [Status.hub(connected: true)]
        let link2 = FakeLink(setup())
        let g = flow(alone, FakePicker([.picked(name: "Clicker")], links: [link2]))
        await g.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(g.phase, .done)
        XCTAssertTrue(alone.calls.contains("attach rig_01"))
        XCTAssertFalse(alone.calls.contains { $0 == "bridge-token" || $0 == "clickers" })
        XCTAssertTrue(setServers(link2).isEmpty)
        XCTAssertEqual(states(.clickerWifi), [.skipped])
    }

    // MARK: Guided path (no setup service): wait for the computer

    func testGuidedPathWaitsForTheComputerThenFinishes() async {
        let offline = Status.hub(clicker: neverOnline, online: false, mode: nil, attach: "pending")
        let server = FakeServer([offline, offline, offline, offline, offline,
                                 Status.hub(clicker: nowOnline, attach: "pending"), Status.hub(clicker: nowOnline, attach: "pending"),
                                 Status.hub(clicker: nowOnline, attach: "pending", connected: true)])
        let picker = FakePicker([])
        let f = flow(server, picker)
        await f.run(.finish, phoneId: "ph_i", accessorySetupAvailable: false)
        XCTAssertEqual(f.phase, .done)
        XCTAssertEqual(picker.picks, 0)
        XCTAssertTrue(phases.contains(.waitingOnline(AttachRoute.oldFirmwareText)))
        XCTAssertEqual(AttachRoute.oldFirmwareText,
                       "This iPhone can't give this Phonepilot Keyboard its Wi-Fi. Set it up on the computer: plug it in with a USB cable, open Phonepilot and choose Attach Phonepilot Keyboard.")
        // Then the Settings step names the Clicker as it is now known.
        XCTAssertTrue(phases.contains(.settings(bluetoothName: "Clicker-9A0B-A")))
        XCTAssertLessThan(phases.firstIndex(of: .waitingOnline(AttachRoute.oldFirmwareText))!,
                          phases.firstIndex(of: .settings(bluetoothName: "Clicker-9A0B-A"))!)
        XCTAssertEqual(reports.filter { $0.step == .clickerOnline },
                       [SetupReport(.clickerOnline, .active, detail: "Waiting for the Phonepilot Keyboard to come online"), SetupReport(.clickerOnline, .done)])
        XCTAssertFalse(reports.contains { $0.step == .clickerWifi }, "the computer reports its own Wi-Fi step")
        XCTAssertTrue(server.calls.contains("test-tap 0.5,0.5"))
    }

    func testGuidedWaitHasNoTimeLimitAndClosingTheSheetEndsIt() async {
        let server = FakeServer([Status.hub(clicker: neverOnline, online: false, mode: nil, attach: "pending")])
        let f = flow(server, FakePicker([]))
        let task = Task { await f.run(.finish, phoneId: "ph_i", accessorySetupAvailable: false) }
        for _ in 0..<2000 where server.calls.count < 50 { await Task.yield() }
        XCTAssertEqual(phases.last, .waitingOnline(AttachRoute.oldFirmwareText), "still waiting after many polls")
        task.cancel()
        await task.value
        XCTAssertEqual(f.phase, .cancelled)
        XCTAssertEqual(reports.last, SetupReport(.clickerOnline, .failed, detail: AttachFlow.closedText))
    }

    func testPickerFindingNothingForANeverOnlineClickerWaitsForTheComputer() async {
        let offline = Status.hub(clicker: neverOnline, online: false, mode: nil, attach: "pending")
        let server = FakeServer([offline])
        let f = flow(server, FakePicker([.notFound]))
        let task = Task { await f.run(.finish, phoneId: "ph_i", accessorySetupAvailable: true) }
        for _ in 0..<1000 where !phases.contains(.waitingOnline(AttachRoute.oldFirmwareText)) { await Task.yield() }
        XCTAssertTrue(phases.contains(.waitingOnline(AttachRoute.oldFirmwareText)))
        XCTAssertFalse(server.calls.contains("use-clicker"), "Phonepilot can't switch a Clicker it never saw")
        task.cancel()
        await task.value
    }

    func testGuidedPathWithAClickerThatWasOnlineBeforeWaitsBrieflyThenSaysSo() async {
        let old = Status.oldClicker
        let server = FakeServer([Status.hub(clicker: old, online: false, attach: "pending")])
        let f = flow(server, FakePicker([]))
        let task = Task { await f.run(.finish, phoneId: "ph_i", accessorySetupAvailable: true) }
        for _ in 0..<2000 where !phases.contains(.waitingOnline(AttachFlow.offlineText)) { await Task.yield() }
        XCTAssertEqual(phases.first, .preparing("Waiting for Clicker F429 to come online…"))
        XCTAssertTrue(phases.contains(.waitingOnline(AttachFlow.offlineText)))
        task.cancel()
        await task.value

        // Back online within the grace: no computer step at all.
        let back = FakeServer([Status.hub(clicker: old, online: false, attach: "pending"), Status.hub(clicker: old, online: false, attach: "pending"),
                               Status.hub(clicker: old, attach: "pending"), Status.hub(clicker: old, attach: "pending", connected: true)])
        let g = flow(back, FakePicker([]))
        await g.run(.finish, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(g.phase, .done)
        XCTAssertFalse(phases.contains { if case .waitingOnline = $0 { true } else { false } })
    }

    // MARK: Copy

    func testComputerLinesFitAReportAndSayTheSameAsAndroid() {
        XCTAssertEqual(ClickerSetupText.onComputer,
                       "You can also set this Phonepilot Keyboard up on the computer: plug it in with a USB cable, open Phonepilot and choose Attach Phonepilot Keyboard.")
        for text in [AttachRoute.oldFirmwareText, AttachRoute.oldIOSText, AttachFlow.offlineText] {
            XCTAssertLessThanOrEqual(text.count, SetupReport.maxDetail, text)
            for banned in ["ESP", "board", "device", "token", "server"] { XCTAssertFalse(text.replacingOccurrences(of: "Keyboard", with: "").contains(banned), "\(banned) in \(text)") }
        }
    }
}
