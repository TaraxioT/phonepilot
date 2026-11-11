import XCTest
@testable import PhoneBridgeKit

final class FrameStoreTests: XCTestCase {
    func testReturnsBufferArrivingDuringSettle() async {
        let store = FrameStore<String>()
        store.put("before")
        async let result = store.latest(after: .milliseconds(300))
        try? await Task.sleep(for: .milliseconds(100))
        store.put("during")
        let got = await result
        XCTAssertEqual(got?.0, "during")
    }

    func testWaitsForSettleBeforeReturning() async {
        let store = FrameStore<String>()
        store.put("a")
        let clock = ContinuousClock()
        let start = clock.now
        _ = await store.latest(after: .milliseconds(200))
        XCTAssertGreaterThanOrEqual(clock.now - start, .milliseconds(195))
    }

    func testReturnsOlderBufferWhenScreenIsStatic() async {
        let store = FrameStore<String>()
        store.put("static")
        let got = await store.latest(after: .milliseconds(50))
        XCTAssertEqual(got?.0, "static")
    }

    func testNilWhenNothingArrived() async {
        let store = FrameStore<String>()
        let got = await store.latest(after: .zero)
        XCTAssertNil(got)
    }

    func testKeepsOnlyLatestAndClear() async {
        let store = FrameStore<Int>()
        for i in 0..<100 { store.put(i) }
        let got = await store.latest(after: .zero)
        XCTAssertEqual(got?.0, 99)
        store.clear()
        let none = await store.latest(after: .zero)
        XCTAssertNil(none)
    }
}
