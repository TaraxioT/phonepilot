import XCTest
@testable import PhoneBridgeKit

/// Every row of `SharePrompter`'s table, plus the activation rules around it.
final class SharePrompterTests: XCTestCase {
    private typealias C = SharePrompter.Conditions

    private func ready(sharing: Bool = false) -> C { C(linked: true, setupDone: true, enabled: true, sharing: sharing) }

    private func activated() -> SharePrompter {
        var p = SharePrompter()
        p.activated()
        return p
    }

    // MARK: The table, from a fresh activation

    func testNotLinkedNeverPresents() {
        for setup in [false, true] { for enabled in [false, true] { for sharing in [false, true] {
            var p = activated()
            XCTAssertEqual(p.update(C(linked: false, setupDone: setup, enabled: enabled, sharing: sharing)), [])
        } } }
    }

    func testSharingOnDoesNothing() {
        var p = activated()
        XCTAssertEqual(p.update(ready(sharing: true)), [])
        XCTAssertTrue(p.sawSharing)
    }

    func testFirstTimeSetupNotDoneDoesNotPresent() {
        var p = activated()
        XCTAssertEqual(p.update(C(linked: true, setupDone: false, enabled: true, sharing: false)), [])
        XCTAssertFalse(p.presented)
    }

    func testSwitchedOffDoesNotPresent() {
        var p = activated()
        XCTAssertEqual(p.update(C(linked: true, setupDone: true, enabled: false, sharing: false)), [])
    }

    func testOffAndReadyPresentsOnce() {
        var p = activated()
        XCTAssertEqual(p.update(ready()), [.present])
        // The heartbeat is read every second; the cancelled (or still open) sheet is not brought up again.
        XCTAssertEqual(p.update(ready()), [])
        XCTAssertEqual(p.update(ready()), [])
    }

    func testSharingEndedInFrontReportsStoppedAndPresentsOnceMore() {
        var p = activated()
        XCTAssertEqual(p.update(ready()), [.present])
        XCTAssertEqual(p.update(ready(sharing: true)), [])  // Start Broadcast pressed
        XCTAssertEqual(p.update(ready()), [.report(.stopped), .present])
        XCTAssertEqual(p.update(ready()), [])
    }

    func testSharingEndedInFrontWithoutAutoStartOnlyReportsStopped() {
        for (setup, enabled) in [(false, true), (true, false), (false, false)] {
            var p = activated()
            let on = C(linked: true, setupDone: setup, enabled: enabled, sharing: true)
            var off = on; off.sharing = false
            XCTAssertEqual(p.update(on), [])
            XCTAssertEqual(p.update(off), [.report(.stopped)], "setup \(setup) enabled \(enabled)")
            XCTAssertEqual(p.update(off), [])
        }
    }

    // MARK: Activations

    func testNothingBeforeTheFirstActivationOrInTheBackground() {
        var p = SharePrompter()
        XCTAssertEqual(p.update(ready()), [])
        p.activated()
        p.backgrounded()
        XCTAssertEqual(p.update(ready()), [])
    }

    func testEachActivationTriesAgain() {
        var p = activated()
        XCTAssertEqual(p.update(ready()), [.present])
        p.backgrounded()
        p.activated()
        XCTAssertEqual(p.update(ready()), [.present])
    }

    func testSharingOnWhenLeftThenOffOnReturnIsNotAStopReport() {
        // Sharing seen in one activation and gone by the next: that ended out of sight, so only the sheet comes up.
        var p = activated()
        XCTAssertEqual(p.update(ready(sharing: true)), [])
        p.backgrounded()
        p.activated()
        XCTAssertEqual(p.update(ready()), [.present])
    }

    func testLaterSettingChangeInTheSameActivation() {
        // Turned on while in front (Details), sharing off: presents then, once.
        var p = activated()
        XCTAssertEqual(p.update(C(linked: true, setupDone: true, enabled: false, sharing: false)), [])
        XCTAssertEqual(p.update(ready()), [.present])
        XCTAssertEqual(p.update(ready()), [])
    }

    // MARK: The press

    func testShownOnlyWhenThePressWasDelivered() {
        var p = activated()
        XCTAssertEqual(p.update(ready()), [.present])
        XCTAssertEqual(p.pressed(delivered: true), [.report(.shown)])
        XCTAssertEqual(p.pressed(delivered: false), [])
        // The picker's button missing doesn't make the app try again in a loop.
        XCTAssertEqual(p.update(ready()), [])
        p.backgrounded()
        XCTAssertEqual(p.pressed(delivered: true), [], "gone to the background before the press landed")
    }

    func testRequestBodies() throws {
        XCTAssertEqual(String(decoding: AppApiClient.encode(SharePromptRequest(.shown)), as: UTF8.self), #"{"state":"shown"}"#)
        XCTAssertEqual(String(decoding: AppApiClient.encode(SharePromptRequest(.stopped)), as: UTF8.self), #"{"state":"stopped"}"#)
    }
}
