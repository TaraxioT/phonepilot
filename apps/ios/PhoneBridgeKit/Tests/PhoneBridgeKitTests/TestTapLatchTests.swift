import XCTest
@testable import PhoneBridgeKit

@MainActor
final class TestTapLatchTests: XCTestCase {
    /// Never times out by itself: the test decides.
    nonisolated static let forever: @Sendable (Duration) async -> Void = { _ in try? await Task.sleep(for: .seconds(3600)) }

    // The real iPhone's order (2026-11-26): the target appears, the tap lands, THEN the ack arrives and the flow waits.
    func testTapBeforeTheWaitCounts() async {
        let latch = TestTapLatch()
        latch.arm()
        latch.tapped()
        let landed = await latch.wait(timeout: .seconds(5), sleep: Self.forever)
        XCTAssertTrue(landed)
    }

    func testTapDuringTheWaitCounts() async {
        let latch = TestTapLatch()
        latch.arm()
        let landed = Task { @MainActor in await latch.wait(timeout: .seconds(5), sleep: Self.forever) }
        await Task.yield()
        latch.tapped()
        let result = await landed.value
        XCTAssertTrue(result)
    }

    func testNoTapTimesOut() async {
        let latch = TestTapLatch()
        latch.arm()
        let landed = await latch.wait(timeout: .seconds(5), sleep: { _ in })
        XCTAssertFalse(landed)
    }

    func testATapBeforeArmingDoesNotCount() async {
        let latch = TestTapLatch()
        latch.tapped()
        latch.arm()
        let landed = await latch.wait(timeout: .seconds(5), sleep: { _ in })
        XCTAssertFalse(landed)
    }

    func testReArmingForgetsTheLastHit() async {
        let latch = TestTapLatch()
        latch.arm()
        latch.tapped()
        latch.arm()  // "Try the tap again"
        let landed = await latch.wait(timeout: .seconds(5), sleep: { _ in })
        XCTAssertFalse(landed)
    }

    func testCancelEndsTheWait() async {
        let latch = TestTapLatch()
        latch.arm()
        let landed = Task { @MainActor in await latch.wait(timeout: .seconds(5), sleep: Self.forever) }
        await Task.yield()
        latch.cancel()
        let result = await landed.value
        XCTAssertFalse(result)
        latch.tapped()  // after cancel: ignored
        let again = await latch.wait(timeout: .seconds(5), sleep: { _ in })
        XCTAssertFalse(again)
    }
}
