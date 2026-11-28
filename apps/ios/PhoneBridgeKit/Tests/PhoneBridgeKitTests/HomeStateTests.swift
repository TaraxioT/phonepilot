import XCTest
@testable import PhoneBridgeKit

/// Builds hub statuses as `/app/status` returns them.
enum Status {
    static let clicker = RigStatus.Clicker(id: "rig_01", name: "Clicker F429", fw: "0.3.0", features: .init(selectPhone: true, ui: true, iosAttach: true))
    static let oldClicker = RigStatus.Clicker(id: "rig_01", name: "Clicker F429", fw: "0.2.0", features: .none)

    /// This iPhone ("ph_i") on a Clicker hub with an iQOO ("ph_a").
    static func hub(clicker: RigStatus.Clicker? = Status.clicker, online: Bool = true, mode: String? = "abs_mouse", active: String? = "ph_i",
                    attach: String? = "attached", connected: Bool = false, run: String? = nil,
                    otherPlatform: String = "android") -> RigStatus {
        let phones = [
            RigStatus.HubPhone(id: "ph_a", name: "iQOO", platform: otherPlatform, active: active == "ph_a", attach: "attached",
                               clickerConnected: active == "ph_a"),
            RigStatus.HubPhone(id: "ph_i", name: "iPhone", platform: "ios", active: active == "ph_i", attach: attach,
                               clickerConnected: connected),
        ]
        return RigStatus(rigId: clicker?.id ?? "phone:ph_i", activeRunId: run,
                         bridge: .init(online: online, fw: clicker?.fw, mode: mode, bleConnected: connected),
                         phone: .init(online: true, platform: "ios"), phones: clicker == nil ? [phones[1]] : phones,
                         clicker: clicker, you: "ph_i")
    }

    /// This iPhone alone, no Clicker.
    static func alone() -> RigStatus {
        RigStatus(rigId: "phone:ph_i", bridge: .init(online: false, bleConnected: false), phone: .init(online: true, platform: "ios"),
                  phones: [RigStatus.HubPhone(id: "ph_i", name: "iPhone", platform: "ios", active: true, attach: nil, clickerConnected: false)],
                  clicker: nil, you: "ph_i")
    }
}

final class ClickerCardTests: XCTestCase {
    func testEveryState() {
        XCTAssertEqual(ClickerCard(Status.alone()), .none)
        XCTAssertEqual(ClickerCard(Status.hub(connected: true)), .connected(name: "Clicker F429"))
        XCTAssertEqual(ClickerCard(Status.hub(attach: "pending")), .finishing(name: "Clicker F429", pending: true))
        XCTAssertEqual(ClickerCard(Status.hub()), .finishing(name: "Clicker F429", pending: false))
        XCTAssertEqual(ClickerCard(Status.hub(mode: "touch")), .switching(name: "Clicker F429"))
        XCTAssertEqual(ClickerCard(Status.hub(mode: "touch", active: "ph_a")), .elsewhere(name: "Clicker F429", phone: "iQOO", busy: false))
        XCTAssertEqual(ClickerCard(Status.hub(active: "ph_a", run: "run_1")), .elsewhere(name: "Clicker F429", phone: "iQOO", busy: true))
        XCTAssertEqual(ClickerCard(Status.hub(active: nil)), .idle(name: "Clicker F429"))
        XCTAssertEqual(ClickerCard(Status.hub(online: false)), .offline(name: "Clicker F429"))
    }

    func testLinesAndActions() {
        XCTAssertEqual(ClickerCard.none.line, "No Phonepilot Keyboard")
        XCTAssertEqual(ClickerCard.none.action, .attach)
        XCTAssertEqual(ClickerCard.connected(name: "C").line, "Attached · connected")
        XCTAssertNil(ClickerCard.connected(name: "C").action)
        XCTAssertEqual(ClickerCard.finishing(name: "C", pending: true).line, "Finish attaching the Phonepilot Keyboard")
        // docs/decisions/copy-glossary.md canonical strings
        XCTAssertEqual(ClickerCard.finishing(name: "C", pending: false).line, "Attached · not connected. Keep it close to this phone.")
        XCTAssertEqual(ClickerCard.switching(name: "C").line, "Switching to this phone…")
        XCTAssertEqual(ClickerCard.offline(name: "C").line, "Phonepilot Keyboard offline")
        XCTAssertEqual(ClickerCard.finishing(name: "C", pending: true).action, .finish)
        XCTAssertEqual(ClickerCard.elsewhere(name: "C", phone: "iQOO", busy: false).line, "Phonepilot Keyboard on iQOO")
        XCTAssertEqual(ClickerCard.elsewhere(name: "C", phone: "iQOO", busy: false).action, .useHere)
        XCTAssertNil(ClickerCard.elsewhere(name: "C", phone: "iQOO", busy: true).action, "no switching during a task")
        XCTAssertEqual(ClickerCard.idle(name: "C").action, .useHere)
        XCTAssertEqual(ClickerCard.elsewhere(name: "C", phone: "iQOO", busy: false).glyph, .elsewhere)
        XCTAssertEqual(ClickerCard.none.glyph, .none)
        XCTAssertEqual(ClickerCard.connected(name: "C").glyph, .attached)
    }

    func testUpdateNoteOnlyWhenTheFirmwareIsWhatLimits() {
        XCTAssertNil(ClickerCard.updateNote(Status.hub(connected: true)))
        XCTAssertNil(ClickerCard.updateNote(Status.hub(clicker: Status.oldClicker, connected: true)))
        XCTAssertEqual(ClickerCard.updateNote(Status.hub(clicker: Status.oldClicker, attach: "pending")),
                       "Update the Phonepilot Keyboard to 0.3.0 to attach it from this app.")
        XCTAssertEqual(ClickerCard.updateNote(Status.hub(clicker: Status.oldClicker, connected: true, otherPlatform: "ios")),
                       "Update the Phonepilot Keyboard to 0.3.0 to switch between two iPhones (or two Android phones).")
        XCTAssertNil(ClickerCard.updateNote(Status.hub(attach: "pending")), "0.3.0 needs no update")
        XCTAssertNil(ClickerCard.updateNote(Status.alone()))
    }

    func testFirmwareVersionsCompareLikeTheContract() {
        XCTAssertTrue(fwAtLeast("0.3.0", "0.3.0"))
        XCTAssertTrue(fwAtLeast("0.3.1", "0.3.0"))
        XCTAssertTrue(fwAtLeast("0.10.0", "0.3.0"))
        XCTAssertTrue(fwAtLeast("0.3", "0.3.0"))
        XCTAssertTrue(fwAtLeast("0.3.0-dev", "0.3.0"))
        XCTAssertFalse(fwAtLeast("0.2.9", "0.3.0"))
        XCTAssertFalse(fwAtLeast(nil, "0.3.0"))
        XCTAssertFalse(fwAtLeast("", "0.3.0"))
    }

    func testBluetoothNameForTheSettingsStep() {
        XCTAssertEqual(ClickerFirmware.bluetoothName(displayName: "Clicker F429", fw: "0.3.0"), "Clicker-F429-A")
        XCTAssertEqual(ClickerFirmware.bluetoothName(displayName: "Clicker f429", fw: "0.2.0"), "PhoneBridge-F429-A")
        XCTAssertEqual(ClickerFirmware.bluetoothName(displayName: "Clicker 00AB", fw: nil), "PhoneBridge-00AB-A")
        XCTAssertNil(ClickerFirmware.bluetoothName(displayName: "Clicker", fw: "0.3.0"))
        XCTAssertNil(ClickerFirmware.bluetoothName(displayName: "Kitchen Clicker", fw: "0.3.0"))
        // The server's name since the renames; before fw 0.3.6 the Bluetooth name kept its old form.
        XCTAssertEqual(ClickerFirmware.bluetoothName(displayName: "Phonepilot Keyboard F429", fw: "0.3.2"), "Clicker-F429-A")
        XCTAssertEqual(ClickerFirmware.bluetoothName(displayName: "Phonepilot Keyboard F429", fw: "0.3.5"), "Clicker-F429-A")
        // fw 0.3.6: the Bluetooth name was "Tappet Keyboard XXXX-<M>".
        XCTAssertEqual(ClickerFirmware.bluetoothName(displayName: "Phonepilot Keyboard 3b9d", fw: "0.3.6"), "Tappet Keyboard 3B9D-A")
        XCTAssertEqual(ClickerFirmware.bluetoothName(displayName: "Tappet Keyboard F429", fw: "0.3.6"), "Tappet Keyboard F429-A")
        XCTAssertEqual(ClickerFirmware.bluetoothName(displayName: "Clicker F429", fw: "0.3.6"), "Tappet Keyboard F429-A")
        // fw ≥ 0.3.7: the Bluetooth name is "Phonepilot Keyboard XXXX-<M>".
        XCTAssertEqual(ClickerFirmware.bluetoothName(displayName: "Phonepilot Keyboard 3b9d", fw: "0.3.7"), "Phonepilot Keyboard 3B9D-A")
        XCTAssertEqual(ClickerFirmware.bluetoothName(displayName: "Tappet Keyboard F429", fw: "0.3.7"), "Phonepilot Keyboard F429-A")
        XCTAssertEqual(ClickerFirmware.bluetoothName(displayName: "Clicker F429", fw: "0.3.7"), "Phonepilot Keyboard F429-A")
        XCTAssertEqual(ClickerFirmware.bluetoothName(displayName: "Phonepilot Keyboard F429", fw: "0.4.0"), "Phonepilot Keyboard F429-A")
        // Hello / Bluetooth names of any generation also carry the id.
        XCTAssertEqual(ClickerFirmware.bluetoothName(displayName: "Phonepilot Keyboard F429-T", fw: "0.3.7"), "Phonepilot Keyboard F429-A")
        XCTAssertEqual(ClickerFirmware.bluetoothName(displayName: "Tappet Keyboard F429-T", fw: "0.3.6"), "Tappet Keyboard F429-A")
        XCTAssertEqual(ClickerFirmware.bluetoothName(displayName: "Clicker-F429", fw: "0.3.6"), "Tappet Keyboard F429-A")
        XCTAssertEqual(ClickerFirmware.bluetoothName(displayName: "Clicker-F429-T", fw: "0.3.3"), "Clicker-F429-A")
        XCTAssertEqual(ClickerFirmware.bluetoothName(displayName: "PhoneBridge-F429", fw: "0.2.0"), "PhoneBridge-F429-A")
        XCTAssertEqual(ClickerFirmware.bluetoothName(displayName: "Phonepilot Keyboard f429", fw: "0.2.0"), "PhoneBridge-F429-A")
        XCTAssertEqual(ClickerFirmware.bluetoothName(displayName: "Phonepilot Keyboard 00AB", fw: nil), "PhoneBridge-00AB-A")
        // No id to go on: nil, whatever the other words.
        for name in ["Phonepilot Keyboard", "Phonepilot Keyboard F42", "Phonepilot Keyboard F4290", "Phonepilot Keyboard G429", "Keyboard F429",
                     "My Phonepilot Keyboard F429", "Phonepilot F429", "Phonepilot", "Tappet Keyboard", "Office Cafe", "Kitchen BEEF",
                     "F429", "", "Clicker F429 2"] {
            XCTAssertNil(ClickerFirmware.bluetoothName(displayName: name, fw: "0.3.0"), name)
            XCTAssertNil(ClickerFirmware.bluetoothName(displayName: name, fw: "0.3.6"), name)
            XCTAssertNil(ClickerFirmware.bluetoothName(displayName: name, fw: "0.3.7"), name)
        }
    }

    func testSettingsHintFallbackAndFormerName() {
        XCTAssertEqual(ClickerFirmware.bluetoothNameFallback,
                       "the entry ending in -A (Phonepilot Keyboard …-A, or Tappet Keyboard …-A or Clicker-…-A on an older Keyboard)")
        // The report detail it ends up in fits.
        XCTAssertLessThanOrEqual("Settings → Bluetooth → \(ClickerFirmware.bluetoothNameFallback)".count, SetupReport.maxDetail)
        XCTAssertEqual(ClickerFirmware.formerBluetoothName("Phonepilot Keyboard 3B9D-A"), "Tappet Keyboard 3B9D-A or Clicker-3B9D-A")
        XCTAssertEqual(ClickerFirmware.formerBluetoothName("Tappet Keyboard 3B9D-A"), "Clicker-3B9D-A")
        XCTAssertNil(ClickerFirmware.formerBluetoothName("Clicker-3B9D-A"))
        XCTAssertNil(ClickerFirmware.formerBluetoothName("PhoneBridge-3B9D-A"))
        XCTAssertNil(ClickerFirmware.formerBluetoothName("Phonepilot Keyboard"))
        XCTAssertNil(ClickerFirmware.formerBluetoothName("Phonepilot"))
        XCTAssertNil(ClickerFirmware.formerBluetoothName("Tappet Keyboard"))
        XCTAssertNil(ClickerFirmware.formerBluetoothName(ClickerFirmware.bluetoothNameFallback))
    }
}

final class ActivityLineTests: XCTestCase {
    private let start: Int64 = 1_762_880_000_000

    private func run(_ status: String, step: Int = 4, last: String? = "Tapped \"Mum\"", ended: Int64? = nil) -> AppActivity {
        AppActivity(run: .init(id: "run_03", prompt: "Send the latest photo\n to Mum", status: status, step: step, last: last,
                               startedAt: start, endedAt: ended))
    }

    func testIdle() throws {
        let idle = try AppApiClient.decode(AppActivity.self, Fixtures.data("AppActivity.idle.json"), status: 200)
        XCTAssertEqual(ActivityLine(idle, now: start), ActivityLine(kind: .idle, task: nil, line: "Nothing right now", meta: nil))
    }

    func testWorkingFixture() throws {
        let a = try AppApiClient.decode(AppActivity.self, Fixtures.data("AppActivity.working.json"), status: 200)
        let line = ActivityLine(a, now: start + 72_000)
        XCTAssertEqual(line, ActivityLine(kind: .working, task: "Send the latest photo to Mum", line: "Tapped \"Mum\"", meta: "Step 04 · 1:12"))
        XCTAssertTrue(line.isLive)
    }

    func testEveryStatus() {
        XCTAssertEqual(ActivityLine(run("queued"), now: start).line, "Starting…")
        XCTAssertEqual(ActivityLine(run("running", last: nil), now: start).line, "Working…")
        XCTAssertEqual(ActivityLine(run("waiting_approval"), now: start).kind, .needsYou)
        XCTAssertEqual(ActivityLine(run("waiting_approval"), now: start).line, "Needs your OK on the computer")
        let done = ActivityLine(run("succeeded", step: 1, last: "Sent the photo to Mum.", ended: start + 3_725_000), now: start + 4_000_000)
        XCTAssertEqual(done, ActivityLine(kind: .done, task: "Send the latest photo to Mum", line: "Done: Sent the photo to Mum.", meta: "1 step · 1:02:05"))
        XCTAssertFalse(done.isLive)
        XCTAssertEqual(ActivityLine(run("failed", last: "The Clicker is offline."), now: start).line, "Stopped: The Clicker is offline.")
        XCTAssertEqual(ActivityLine(run("failed", last: nil), now: start).line, "Stopped before it finished")
        XCTAssertEqual(ActivityLine(run("cancelled", ended: start + 9_000), now: start + 60_000).meta, "4 steps · 0:09")
        XCTAssertEqual(ActivityLine(run("succeeded", last: nil), now: start).line, "Done: Send the latest photo to Mum")
    }

    func testClockAndPadding() {
        XCTAssertEqual(ActivityLine.clock(ms: -5), "0:00")
        XCTAssertEqual(ActivityLine.clock(ms: 59_999), "0:59")
        XCTAssertEqual(ActivityLine.clock(ms: 600_000), "10:00")
        XCTAssertEqual(ActivityLine.pad(12), "12")
    }
}
