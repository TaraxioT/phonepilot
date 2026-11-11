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
        let client = HubClient(url: hub.url(path: "/ws/phone?rig=rig_1"), token: "tok", hello: .sample) { msg in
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
        let client = HubClient(url: hub.url(path: "/ws/phone?rig=r"), token: "t", hello: .sample) { _ in nil }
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
