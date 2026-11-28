import XCTest
@testable import PhoneBridgeKit

final class BackoffTests: XCTestCase {
    func testDoublesUpToThirtySecondsAndResets() {
        var b = Backoff()
        XCTAssertEqual((0..<7).map { _ in b.next() }, [.seconds(1), .seconds(2), .seconds(4), .seconds(8), .seconds(16), .seconds(30), .seconds(30)])
        b.reset()
        XCTAssertEqual(b.next(), .seconds(1))
    }
}

final class HubClientTests: XCTestCase {
    func testSendsHelloWithBearerAndAnswersFrameRequests() async throws {
        let hub = try TestHub()
        defer { hub.stop() }
        let client = HubClient(url: hub.url(path: "/ws/phone"), token: "tok", hello: .sample) { msg in
            if case .frameRequest(let r) = msg { return .frameError(FrameError(id: r.id, err: .notBroadcasting)) }
            return nil
        }
        client.start()
        defer { client.stop() }

        let conn = try await hub.nextConnection(timeout: 5)
        XCTAssertEqual(conn.authorization, "Bearer tok")
        let hello = try await conn.receive(timeout: 5)
        XCTAssertTrue(hello.contains(#""t":"hello""#))
        XCTAssertTrue(hello.contains(#""clipboard":false"#))

        try await conn.send(#"{"t":"frame_req","id":"f1","settleMs":0}"#)
        let reply = try await conn.receive(timeout: 5)
        XCTAssertEqual(try JSONSerialization.jsonObject(with: Data(reply.utf8)) as! NSDictionary,
                       ["t": "frame_err", "id": "f1", "err": "not_broadcasting"])
    }

    func testReconnectsAfterServerCloses() async throws {
        let hub = try TestHub()
        defer { hub.stop() }
        let client = HubClient(url: hub.url(path: "/ws/phone"), token: "t", hello: .sample) { _ in nil }
        client.start()
        defer { client.stop() }
        let first = try await hub.nextConnection(timeout: 5)
        _ = try await first.receive(timeout: 5)
        first.close()
        let second = try await hub.nextConnection(timeout: 5)
        let hello = try await second.receive(timeout: 5)
        XCTAssertTrue(hello.contains(#""role":"phone""#))
    }
}

extension PhoneHello {
    static let sample = PhoneHello(platform: .ios, appVer: "0.1.0", osVer: "27.0.1", screen: .init(w: 1206, h: 2622),
                                   caps: .init(ocr: true, a11y: false, findPointer: false, clipboard: false))
}

final class HubCloseTests: XCTestCase {
    func testMovedReconnectsAtOnceRemovedStopsOthersBackOff() {
        XCTAssertEqual(HubClose.action(forClose: 4005), .reconnectNow)
        XCTAssertEqual(HubClose.action(forClose: 4004), .stop)
        for code in [nil, 1000, 1006, 4000, 4001, 4002, 4003] { XCTAssertEqual(HubClose.action(forClose: code), .backoff) }
    }

    func testMovedCloseReconnectsWithTheSameTokenAtOnce() async throws {
        let hub = try TestHub()
        defer { hub.stop() }
        let states = StateLog()
        let client = HubClient(url: hub.url(path: "/ws/phone"), token: "tok", hello: .sample) { _ in nil }
        client.onState = { states.add($0) }
        client.start()
        defer { client.stop() }
        let first = try await hub.nextConnection(timeout: 5)
        _ = try await first.receive(timeout: 5)
        let closedAt = Date()
        try await first.close(code: HubClose.moved)
        let second = try await hub.nextConnection(timeout: 5)
        XCTAssertLessThan(Date().timeIntervalSince(closedAt), 0.9, "no backoff after 4005")
        XCTAssertEqual(second.authorization, "Bearer tok")
        let hello = try await second.receive(timeout: 5)
        XCTAssertTrue(hello.contains(#""t":"hello""#))
        XCTAssertFalse(states.all.contains { if case .waiting = $0 { true } else { false } })
    }

    func testRemovedCloseStopsForGood() async throws {
        let hub = try TestHub()
        defer { hub.stop() }
        let states = StateLog()
        let client = HubClient(url: hub.url(path: "/ws/phone"), token: "tok", hello: .sample) { _ in nil }
        client.onState = { states.add($0) }
        client.start()
        defer { client.stop() }
        let first = try await hub.nextConnection(timeout: 5)
        _ = try await first.receive(timeout: 5)
        try await first.close(code: HubClose.removed)
        for _ in 0..<50 where !states.all.contains(.removed) { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertEqual(states.all.last, .removed)
        try await Task.sleep(for: .milliseconds(1500))
        XCTAssertEqual(hub.accepted, 1, "no reconnect after 4004")
    }

    /// A phone removed while it had no socket open: the Worker refuses the upgrade with 401 (cloud routes/ws.ts).
    func testUpgradeRefusedWith401StopsForGood() async throws {
        let server = try RawHTTPServer(status: 401, reason: "Unauthorized", body: #"{"error":"unauthorized","detail":"bad phone token"}"#)
        defer { server.stop() }
        let states = StateLog()
        let client = HubClient(url: server.url(path: "/ws/phone"), token: "dead", hello: .sample) { _ in nil }
        client.onState = { states.add($0) }
        client.start()
        defer { client.stop() }
        for _ in 0..<50 where !states.all.contains(.removed) { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertEqual(states.all.last, .removed)
        try await Task.sleep(for: .milliseconds(1500))
        XCTAssertEqual(server.requests, 1, "no reconnect after 401")
    }

    func testUpgradeRefusedOtherwiseBacksOff() async throws {
        let server = try RawHTTPServer(status: 503, reason: "Service Unavailable", body: #"{"error":"internal"}"#)
        defer { server.stop() }
        let states = StateLog()
        let client = HubClient(url: server.url(path: "/ws/phone"), token: "tok", hello: .sample) { _ in nil }
        client.onState = { states.add($0) }
        client.start()
        defer { client.stop() }
        let waiting = { states.all.contains { if case .waiting = $0 { true } else { false } } }
        for _ in 0..<50 where !waiting() { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertTrue(waiting())
        XCTAssertFalse(states.all.contains(.removed))
    }
}

final class StateLog: @unchecked Sendable {
    private let lock = NSLock()
    private var states: [HubClient.State] = []
    func add(_ s: HubClient.State) { lock.withLock { states.append(s) } }
    var all: [HubClient.State] { lock.withLock { states } }
}
