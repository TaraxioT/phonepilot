import XCTest
@testable import PhoneBridgeKit

/// Every way an attach can end short of done leaves the server a `failed` report with a detail; a setup-only link
/// (fw 0.3.1, the Clicker serving another phone) is attached right away; reports are flushed before `run` returns.
@MainActor final class AttachFlowReportTests: XCTestCase {
    private var reports: [SetupReport] = []
    private var flushes = 0
    /// Reports made before each flush.
    private var reportsAtFlush: [Int] = []

    private func flow(_ server: FakeServer, _ picker: FakePicker, _ prompts: FakePrompts = FakePrompts()) -> AttachFlow {
        reports = []; flushes = 0; reportsAtFlush = []
        return AttachFlow(server: server, picker: picker, prompts: prompts, clock: FakeClock(), report: { [unowned self] step, state, detail in
            reports.append(SetupReport(step, state, detail: detail))
        }, flush: { [unowned self] in
            flushes += 1
            reportsAtFlush.append(reports.count)
        })
    }

    private func setup(rig: String? = "rig_01", wifi: String = "connected", server: String = "online", mode: String = "abs_mouse",
                       phoneId: String? = nil, fw: String = "0.3.0") -> SetupStatus {
        SetupStatus(fw: fw, mode: mode, wifi: wifi, ssid: wifi == "connected" ? "HomeNet" : nil, server: server, rigId: rig,
                    bleConnected: true, phoneId: phoneId)
    }

    // MARK: Every failure path reports failed

    private struct Case {
        let name: String
        let step: SetupStep
        let detail: String
        let make: @MainActor () -> (FakeServer, FakePicker, FakePrompts)
        var entry: AttachEntry = .attach
        var ask = true
    }

    private func failureCases() -> [Case] {
        [
            Case(name: "status fails before anything", step: .clickerFound,
                 detail: "Can't reach Phonepilot. Check this iPhone's internet connection.") {
                let s = FakeServer([Status.alone()])
                s.statusError = AppApiError(code: "network", detail: "offline")
                return (s, FakePicker([]), FakePrompts())
            },
            Case(name: "no way on this iPhone", step: .clickerFound, detail: AttachRoute.oldIOSText,
                 make: { (FakeServer([Status.alone()]), FakePicker([]), FakePrompts()) }, ask: false),
            Case(name: "use it here refused", step: .clickerFound, detail: "A task is using this Phonepilot Keyboard. Stop it or wait for it to finish.") {
                let s = FakeServer([Status.hub(active: "ph_a", run: "run_1")])
                s.useResult = .failure(AppApiError(code: "busy", status: 409, detail: "A task is using this Phonepilot Keyboard. Stop it or wait for it to finish."))
                return (s, FakePicker([]), FakePrompts())
            },
            Case(name: "picker closed, nothing known", step: .clickerFound,
                 detail: "Picker closed without a Phonepilot Keyboard. \(AttachRoute.noClickerText)",
                 make: { (FakeServer([Status.alone()]), FakePicker([.cancelled]), FakePrompts()) }),
            Case(name: "picker found nothing, nothing known", step: .clickerFound,
                 detail: "No Phonepilot Keyboard found nearby. \(AttachRoute.noClickerText)",
                 make: { (FakeServer([Status.alone()]), FakePicker([.notFound]), FakePrompts()) }),
            Case(name: "picker failed, nothing known", step: .clickerFound,
                 detail: "Adding the Phonepilot Keyboard failed. \(AttachRoute.noClickerText)",
                 make: { (FakeServer([Status.alone()]), FakePicker([.failed("Attaching over Bluetooth didn't finish.")]), FakePrompts()) }),
            Case(name: "picker blocked", step: .clickerFound, detail: "Bluetooth for Phonepilot is off. Turn it on in Settings → Phonepilot.",
                 make: { (FakeServer([Status.alone()]), FakePicker([.blocked("Bluetooth for Phonepilot is off. Turn it on in Settings → Phonepilot.")]), FakePrompts()) }),
            Case(name: "picker closed, Clicker known", step: .clickerFound, detail: "Cancelled on the phone.",
                 make: { (FakeServer([Status.hub()]), FakePicker([.cancelled]), FakePrompts()) }),
            Case(name: "Bluetooth connect timed out", step: .clickerConnected,
                 detail: "Bluetooth connection timed out. Keep the Phonepilot Keyboard close to this iPhone and try again.") {
                let p = FakePicker([.picked(name: "Clicker")])
                p.connectError = .timeout
                return (FakeServer([Status.alone()]), p, FakePrompts())
            },
            Case(name: "Bluetooth connect failed with a reason", step: .clickerConnected, detail: "Bluetooth is off. Turn it on in Control Center, then try again.") {
                let p = FakePicker([.picked(name: "Clicker")])
                p.connectError = .failed("Bluetooth is off. Turn it on in Control Center, then try again.")
                return (FakeServer([Status.alone()]), p, FakePrompts())
            },
            Case(name: "claim timed out", step: .clickerConnected, detail: "The Phonepilot Keyboard didn't answer. Keep it close to this iPhone and try again.") {
                let link = FakeLink(self.setup())
                link.claimError = .timeout
                return (FakeServer([Status.alone()]), FakePicker([.picked(name: "Clicker")], links: [link]), FakePrompts())
            },
            Case(name: "status read failed", step: .clickerConnected, detail: "The Phonepilot Keyboard disconnected. Keep it close to this iPhone and try again.") {
                let link = FakeLink(self.setup())
                link.readError = .disconnected
                return (FakeServer([Status.alone()]), FakePicker([.picked(name: "Clicker")], links: [link]), FakePrompts())
            },
            Case(name: "/app/attach refused", step: .clickerConnected,
                 detail: "Update the Clicker to 0.3.0 to switch between two iPhones (or two Android phones).") {
                let s = FakeServer([Status.alone()])
                s.attachResult = .failure(AppApiError(code: "conflict", status: 409,
                                                      detail: "Update the Clicker to 0.3.0 to switch between two iPhones (or two Android phones)."))
                return (s, FakePicker([.picked(name: "Clicker")], links: [FakeLink(self.setup(rig: "rig_09"))]), FakePrompts())
            },
            Case(name: "new Clicker refused", step: .clickerConnected, detail: "Can't reach Phonepilot. Check this iPhone's internet connection.") {
                let s = FakeServer([Status.alone()])
                s.newClickerResult = .failure(AppApiError(code: "network"))
                return (s, FakePicker([.picked(name: "Clicker")], links: [FakeLink(self.setup(rig: nil, wifi: "unset", server: "unset"))]), FakePrompts())
            },
            Case(name: "Wi-Fi cancelled", step: .clickerWifi, detail: "Cancelled on the phone.",
                 make: { (FakeServer([Status.hub()]), FakePicker([.picked(name: "Clicker")], links: [FakeLink(self.setup(wifi: "unset", server: "unset"))]), FakePrompts()) }),
            Case(name: "never online", step: .clickerOnline, detail: "The Phonepilot Keyboard can't reach Phonepilot. Check the Wi-Fi.",
                 make: { (FakeServer([Status.alone()]), FakePicker([.picked(name: "Clicker")], links: [FakeLink(self.setup(rig: nil, server: "unset"))]), FakePrompts()) }),
            Case(name: "didn't restart as a mouse", step: .clickerConnected,
                 detail: "The Phonepilot Keyboard didn't restart for this iPhone. Check that it is plugged in, then try again.") {
                let s = FakeServer([Status.hub(), Status.hub(), Status.hub(mode: "touch")])
                return (s, FakePicker([.picked(name: "Clicker")], links: [FakeLink(self.setup(mode: "touch"))]), FakePrompts())
            },
            Case(name: "second pick declined", step: .clickerConnected, detail: "Cancelled on the phone.") {
                let prompts = FakePrompts()
                prompts.confirmMouse = false
                return (FakeServer([Status.hub()]), FakePicker([.picked(name: "Clicker")], links: [FakeLink(self.setup(mode: "touch"))]), prompts)
            },
            Case(name: "second picker closed", step: .clickerConnected, detail: "Cancelled on the phone.") {
                (FakeServer([Status.hub()]), FakePicker([.picked(name: "Clicker"), .cancelled], links: [FakeLink(self.setup(mode: "touch"))]), FakePrompts())
            },
            Case(name: "test tap refused", step: .testTap, detail: "The Clicker is on another phone. Tap Use it here on iPhone first.", make: {
                let s = FakeServer([Status.hub(connected: true)])
                s.acks = [.failure(AppApiError(code: "needs_clicker", status: 409, detail: "The Clicker is on another phone. Tap Use it here on iPhone first."))]
                return (s, FakePicker([]), FakePrompts())
            }, entry: .finish),
        ]
    }

    func testEveryFailurePathReportsFailedWithADetail() async {
        for c in failureCases() {
            let (server, picker, prompts) = c.make()
            let f = flow(server, picker, prompts)
            await f.run(c.entry, phoneId: "ph_i", accessorySetupAvailable: c.ask)
            XCTAssertNotEqual(f.phase, .done, c.name)
            XCTAssertEqual(reports.last, SetupReport(c.step, .failed, detail: c.detail), c.name)
            XCTAssertEqual(flushes, 1, "\(c.name): one flush at the end")
            XCTAssertEqual(reportsAtFlush, [reports.count], "\(c.name): flushed after the last report")
        }
    }

    func testClosingTheSheetReportsTheStepItWasOn() async {
        let server = FakeServer([Status.hub()])
        let f = flow(server, FakePicker([.picked(name: "Clicker")], links: [FakeLink(setup())]))
        var phases: [AttachPhase] = []
        f.onPhase = { phases.append($0) }
        let task = Task { await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true) }
        for _ in 0..<500 where !phases.contains(.settings(bluetoothName: "Clicker-F429-A")) { await Task.yield() }
        task.cancel()
        await task.value
        XCTAssertEqual(f.phase, .cancelled)
        XCTAssertEqual(reports.last, SetupReport(.clickerConnected, .failed, detail: AttachFlow.closedText))
        XCTAssertEqual(reportsAtFlush, [reports.count])
    }

    func testRetryAndSkipFlushToo() async {
        let server = FakeServer([Status.hub(connected: true)])
        server.acks = [.success(DeviceAck(id: "a", ok: false, err: "ble_disconnected", durMs: 0))]
        let f = flow(server, FakePicker([]))
        await f.run(.finish, phoneId: "ph_i", accessorySetupAvailable: true)
        await f.retryTestTap()
        XCTAssertEqual(flushes, 2)
        XCTAssertEqual(reports.last?.state, .failed)
        XCTAssertEqual(reportsAtFlush.last, reports.count)
    }

    // MARK: Setup-only link (fw 0.3.1 serving another phone)

    func testSetupOnlyLinkWithAnotherPhonesIdAttachesRightAway() async {
        // No Clicker attached to this iPhone; the Clicker is online in touch mode serving the iQOO ("ph_a"), so this
        // iPhone gets a setup-only link and the status names the iQOO.
        let server = FakeServer([Status.alone()])
        server.after["attach rig_01"] = [Status.hub(mode: "touch", active: "ph_a"), Status.hub(mode: "touch", active: "ph_a")]
        server.after["use-clicker"] = [Status.hub(mode: "touch"), Status.hub(), Status.hub(connected: true)]
        let setupOnly = FakeLink(setup(mode: "touch", phoneId: "ph_a", fw: "0.3.1"))
        let mouse = FakeLink(setup(mode: "abs_mouse", phoneId: "ph_i", fw: "0.3.1"))
        let picker = FakePicker([.picked(name: "Clicker"), .picked(name: "Clicker")], links: [setupOnly, mouse])
        let f = flow(server, picker)
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)

        XCTAssertEqual(f.phase, .done)
        // claim + status read, then /app/attach as the very next server call.
        XCTAssertEqual(setupOnly.sent, [.claim(phoneId: "ph_i")], "no Wi-Fi or server settings for a Clicker already online")
        XCTAssertEqual(Array(server.calls.prefix(2)), ["status", "attach rig_01"])
        XCTAssertFalse(server.calls.contains("clickers"), "another phone's id doesn't make it a new Clicker")
        XCTAssertTrue(server.calls.contains("use-clicker"))
        XCTAssertEqual(mouse.sent, [.claim(phoneId: "ph_i")])
        XCTAssertFalse(reports.contains { $0.state == .failed }, "the other phone's id is not a failure: \(reports)")
        XCTAssertEqual(reports.filter { $0.step == .clickerWifi }.map(\.state), [.skipped])
        XCTAssertEqual(reports.filter { $0.step == .clickerOnline }.map(\.state), [.done])
        XCTAssertEqual(reports.last, SetupReport(.testTap, .done, detail: "Tapped"))
        XCTAssertEqual(reportsAtFlush, [reports.count])
    }

    // MARK: Flushed through the real reporter

    func testReportsReachTheServerBeforeRunReturns() async {
        let fake = FakeSend()
        let reporter = SetupProgressReporter(retryDelay: .zero) { r throws(AppApiError) in
            try? await Task.sleep(for: .milliseconds(15))
            try fake.send(r)
        }
        let queue = SetupReportQueue(reporter)
        let f = AttachFlow(server: FakeServer([Status.alone()]), picker: FakePicker([.notFound]), prompts: FakePrompts(), clock: FakeClock(),
                           report: { step, state, detail in queue.post(step, state, detail: detail) },
                           flush: { await queue.flush() })
        await f.run(.attach, phoneId: "ph_i", accessorySetupAvailable: true)
        XCTAssertEqual(f.phase, .notFound)
        XCTAssertEqual(fake.sent.last, SetupReport(.clickerFound, .failed, detail: "No Phonepilot Keyboard found nearby. \(AttachRoute.noClickerText)"))
        XCTAssertEqual(fake.sent.first?.step, .clickerFound)
        XCTAssertEqual(fake.sent.first?.state, .active, "clicker_found active went out before the picker result")
    }
}
