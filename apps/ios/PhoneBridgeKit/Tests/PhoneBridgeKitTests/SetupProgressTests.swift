import XCTest
@testable import PhoneBridgeKit

/// Records what the reporter sends; fails the first `failures` sends with `error`.
final class FakeSend: @unchecked Sendable {
    private let lock = NSLock()
    private var log: [SetupReport] = []
    private var failures: Int
    private let error: AppApiError
    init(failures: Int = 0, error: AppApiError = AppApiError(code: "network")) { self.failures = failures; self.error = error }
    var sent: [SetupReport] { lock.withLock { log } }
    func send(_ r: SetupReport) throws(AppApiError) {
        let fail: Bool = lock.withLock {
            log.append(r)
            if failures > 0 { failures -= 1; return true }
            return false
        }
        if fail { throw error }
    }
}

final class SetupProgressTests: XCTestCase {
    func testSendsInOrderAndDropsRepeats() async {
        let fake = FakeSend()
        let r = SetupProgressReporter(retryDelay: .zero) { report throws(AppApiError) in try fake.send(report) }
        await r.report(.linked, .done)
        await r.report(.screen, .active)
        await r.report(.screen, .active)
        await r.flush()
        await r.report(.screen, .active)
        await r.report(.screen, .done)
        await r.report(.permissions, .done)
        await r.flush()
        await r.report(.linked, .done)
        await r.flush()
        XCTAssertEqual(fake.sent, [SetupReport(.linked, .done), SetupReport(.screen, .active), SetupReport(.screen, .done),
                                   SetupReport(.permissions, .done)])
        let delivered = await r.delivered
        XCTAssertEqual(delivered, fake.sent)
    }

    func testANewerReportReplacesAWaitingOne() async {
        let fake = FakeSend()
        let r = SetupProgressReporter(retryDelay: .zero) { report throws(AppApiError) in
            try? await Task.sleep(for: .milliseconds(20))
            try fake.send(report)
        }
        await r.report(.linked, .done)          // goes out first
        await r.report(.clickerWifi, .active)   // waits…
        await r.report(.clickerWifi, .failed, detail: "Wrong Wi-Fi password. Check it and try again.")  // …and is replaced
        await r.flush()
        XCTAssertEqual(fake.sent.map(\.step), [.linked, .clickerWifi])
        XCTAssertEqual(fake.sent.last?.state, .failed)
    }

    func testNetworkFailuresRetryThenDeliver() async {
        let fake = FakeSend(failures: 2)
        let r = SetupProgressReporter(retryDelay: .zero) { report throws(AppApiError) in try fake.send(report) }
        await r.report(.ready, .done)
        await r.flush()
        XCTAssertEqual(fake.sent.count, 3)
        let delivered = await r.delivered
        XCTAssertEqual(delivered, [SetupReport(.ready, .done)])
    }

    func testRefusedReportIsDroppedNotRetried() async {
        let fake = FakeSend(failures: 1, error: AppApiError(code: "bad_request", status: 400))
        let r = SetupProgressReporter(retryDelay: .zero) { report throws(AppApiError) in try fake.send(report) }
        await r.report(.screen, .done)
        await r.report(.permissions, .done)
        await r.flush()
        XCTAssertEqual(fake.sent.map(\.step), [.screen, .permissions])
        let delivered = await r.delivered
        XCTAssertEqual(delivered.map(\.step), [.permissions])
    }

    func testRemovedPhoneStopsReporting() async {
        let fake = FakeSend(failures: 1, error: AppApiError(code: "unauthorized", status: 401))
        let r = SetupProgressReporter(retryDelay: .zero) { report throws(AppApiError) in try fake.send(report) }
        await r.report(.screen, .done)
        await r.report(.permissions, .done)
        await r.flush()
        await r.report(.ready, .done)
        await r.flush()
        XCTAssertEqual(fake.sent.map(\.step), [.screen])
        let stopped = await r.stopped
        XCTAssertTrue(stopped)
        // A new link builds a new reporter, which reports again.
        let next = SetupProgressReporter(retryDelay: .zero) { report throws(AppApiError) in try fake.send(report) }
        await next.report(.linked, .done)
        await next.flush()
        XCTAssertEqual(fake.sent.map(\.step), [.screen, .linked])
    }

    func testANewReporterReportsEveryStepAgain() async {
        let fake = FakeSend()
        let r = SetupProgressReporter(retryDelay: .zero) { report throws(AppApiError) in try fake.send(report) }
        await r.report(.linked, .done)
        await r.flush()
        let next = SetupProgressReporter(retryDelay: .zero) { report throws(AppApiError) in try fake.send(report) }
        await next.report(.linked, .done)
        await next.flush()
        XCTAssertEqual(fake.sent.count, 2)
    }

    func testAWaitingFailureIsNeverReplaced() async {
        let fake = FakeSend()
        let r = SetupProgressReporter(retryDelay: .zero) { report throws(AppApiError) in
            try? await Task.sleep(for: .milliseconds(20))
            try fake.send(report)
        }
        await r.report(.linked, .done)                                                   // in flight
        await r.report(.clickerWifi, .failed, detail: "Wrong Wi-Fi password. Check it and try again.")  // waits
        await r.report(.clickerWifi, .active)                                            // follows it, doesn't replace it
        await r.report(.clickerWifi, .done, detail: "HomeNet")                           // replaces the waiting active
        await r.flush()
        XCTAssertEqual(fake.sent, [SetupReport(.linked, .done),
                                   SetupReport(.clickerWifi, .failed, detail: "Wrong Wi-Fi password. Check it and try again."),
                                   SetupReport(.clickerWifi, .done, detail: "HomeNet")])
    }

    func testAReportForTheStepInFlightStillGoesOut() async {
        let fake = FakeSend()
        let r = SetupProgressReporter(retryDelay: .zero) { report throws(AppApiError) in
            try? await Task.sleep(for: .milliseconds(20))
            try fake.send(report)
        }
        await r.report(.clickerFound, .active)
        await r.flush()
        await r.report(.clickerFound, .failed, detail: "No Clicker found nearby.")  // in flight
        await r.report(.clickerFound, .active)                                     // the same as last sent, but newer than what's in flight
        await r.flush()
        XCTAssertEqual(fake.sent.map(\.state), [.active, .failed, .active])
    }

    func testANewReporterWhileTheOldOneIsSendingDoesNotSwallowTheNextReport() async {
        let fake = FakeSend()
        let slowSend: SetupProgressReporter.Send = { report throws(AppApiError) in
            try? await Task.sleep(for: .milliseconds(20))
            try fake.send(report)
        }
        let r = SetupProgressReporter(retryDelay: .zero, send: slowSend)
        await r.report(.linked, .done)
        try? await Task.sleep(for: .milliseconds(5))   // now in flight
        let next = SetupProgressReporter(retryDelay: .zero, send: slowSend)
        await next.report(.clickerFound, .active)
        await r.flush()
        await next.flush()
        XCTAssertEqual(Set(fake.sent.map(\.step)), [.linked, .clickerFound])
        XCTAssertEqual(fake.sent.count, 2)
    }

    @MainActor func testTheQueueKeepsCallOrderAndFlushes() async {
        let fake = FakeSend()
        let r = SetupProgressReporter(retryDelay: .zero) { report throws(AppApiError) in
            try? await Task.sleep(for: .milliseconds(2))
            try fake.send(report)
        }
        let q = SetupReportQueue(r)
        // Posted synchronously, one after another: they must reach the server in this order.
        let steps: [(SetupStep, SetupStepState)] = [(.clickerFound, .active), (.clickerFound, .done), (.clickerConnected, .active),
                                                    (.clickerConnected, .failed)]
        for (step, state) in steps { q.post(step, state, detail: "\(step.rawValue) \(state.rawValue)") }
        await q.flush()
        let sent = fake.sent
        // A waiting non-failure may be replaced by a newer report of its step, but order and the failure survive.
        XCTAssertEqual(sent.last, SetupReport(.clickerConnected, .failed, detail: "clicker_connected failed"))
        XCTAssertEqual(sent.map(\.step), sent.map(\.step).sorted { $0.order < $1.order })
        XCTAssertTrue(sent.contains(SetupReport(.clickerFound, .done, detail: "clicker_found done")))
    }
}

private extension SetupStep {
    var order: Int { SetupStep.allCases.firstIndex(of: self)! }
}
