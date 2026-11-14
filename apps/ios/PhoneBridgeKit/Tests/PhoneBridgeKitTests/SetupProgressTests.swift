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
        await r.reset()
        await r.report(.linked, .done)
        await r.flush()
        XCTAssertEqual(fake.sent.map(\.step), [.screen, .linked])
    }

    func testResetReportsEveryStepAgain() async {
        let fake = FakeSend()
        let r = SetupProgressReporter(retryDelay: .zero) { report throws(AppApiError) in try fake.send(report) }
        await r.report(.linked, .done)
        await r.flush()
        await r.reset()
        await r.report(.linked, .done)
        await r.flush()
        XCTAssertEqual(fake.sent.count, 2)
    }
}
