import XCTest
@testable import PhoneBridgeKit

final class AppApiTests: XCTestCase {
    private let pairing = PairingPayload(origin: URL(string: "https://esp.example.dev")!, rigId: "rig_01", token: "pt_secret")

    // MARK: Request building

    func testStatusRequestCarriesPairingCredentials() {
        let r = AppApiClient(pairing: pairing).request(.status)
        XCTAssertEqual(r.httpMethod, "GET")
        XCTAssertEqual(r.url?.absoluteString, "https://esp.example.dev/app/status")
        XCTAssertEqual(r.value(forHTTPHeaderField: "Authorization"), "Bearer pt_secret")
        XCTAssertEqual(r.value(forHTTPHeaderField: "X-Rig-Id"), "rig_01")
        XCTAssertNil(r.httpBody)
    }

    func testUseBoardIsAPostWithAnEmptyJsonBody() {
        let p = PairingPayload(origin: URL(string: "http://localhost:8787")!, rigId: "r", token: "t")
        let r = AppApiClient(pairing: p).request(.useBoard)
        XCTAssertEqual(r.httpMethod, "POST")
        XCTAssertEqual(r.url?.absoluteString, "http://localhost:8787/app/use-board")
        XCTAssertEqual(r.value(forHTTPHeaderField: "Content-Type"), "application/json")
        XCTAssertEqual(r.httpBody, Data("{}".utf8))
    }

    // MARK: Decoding

    func testDecodesRigStatusFixtures() throws {
        let names = try Fixtures.names(prefix: "RigStatus")
        XCTAssertGreaterThanOrEqual(names.count, 2)
        for name in names {
            let s = try AppApiClient.decode(try Fixtures.data(name), status: 200)
            XCTAssertFalse(s.rigId.isEmpty, name)
        }
        let online = try AppApiClient.decode(try Fixtures.data("RigStatus.online.json"), status: 200)
        XCTAssertEqual(online.bridge.mode, "touch")
        XCTAssertNil(online.phones)
    }

    func testDecodingToleratesUnknownFieldsAndValues() throws {
        let json = #"""
        {"rigId":"rig_01","paused":false,"activeRunId":null,"future":{"x":1},
         "bridge":{"online":true,"mode":"pen","bleConnected":true,"lastSeen":null,"rssi":-40},
         "phone":{"online":true,"platform":"ios","screen":{"w":1179,"h":2556},"lastSeen":1762880000000},
         "phones":[{"id":"ph_a","name":"Pixel","platform":"android","online":true,"active":true,"lastSeen":null,"extra":true}],
         "you":"ph_i"}
        """#
        let s = try AppApiClient.decode(Data(json.utf8), status: 200)
        XCTAssertEqual(s.bridge.mode, "pen")
        XCTAssertEqual(s.phones?.first?.name, "Pixel")
        XCTAssertEqual(s.you, "ph_i")
    }

    func testErrorsDecodeAsApiError() {
        XCTAssertThrowsError(try AppApiClient.decode(Data(#"{"error":"busy","detail":"a task is running on this board"}"#.utf8), status: 409)) {
            let e = $0 as! AppApiError
            XCTAssertEqual(e, AppApiError(code: "busy", status: 409, detail: "a task is running on this board"))
            XCTAssertTrue(e.isBusy)
            XCTAssertEqual(e.message, "A task is running on the board. Try when it ends.")
        }
        XCTAssertThrowsError(try AppApiClient.decode(Data("<html>".utf8), status: 502)) {
            XCTAssertEqual(($0 as! AppApiError).code, "http_502")
        }
        XCTAssertThrowsError(try AppApiClient.decode(Data("{}".utf8), status: 200)) {
            XCTAssertEqual(($0 as! AppApiError).code, "bad_response")
        }
    }

    // MARK: Over the wire

    func testUseBoardRoundTripThroughURLSession() async throws {
        StubProtocol.respond { req in
            XCTAssertEqual(req.value(forHTTPHeaderField: "X-Rig-Id"), "rig_01")
            return (200, #"{"rigId":"rig_01","paused":false,"activeRunId":null,"bridge":{"online":false,"bleConnected":false,"lastSeen":null},"phone":{"online":true,"lastSeen":null},"phones":[{"id":"ph_i","name":"iPhone","platform":"ios","online":true,"active":true,"lastSeen":null}],"you":"ph_i"}"#)
        }
        let client = AppApiClient(pairing: pairing, session: StubProtocol.session())
        let s = try await client.useBoard()
        XCTAssertEqual(StubProtocol.lastRequest?.httpMethod, "POST")
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/app/use-board")
        XCTAssertTrue(BoardLink(s).holdsBoard)
        XCTAssertFalse(BoardLink(s).connected)
    }

    func testUnauthorizedOverTheWire() async {
        StubProtocol.respond { _ in (401, #"{"error":"unauthorized","detail":"phone token and X-Rig-Id required"}"#) }
        do {
            _ = try await AppApiClient(pairing: pairing, session: StubProtocol.session()).status()
            XCTFail("expected an error")
        } catch {
            XCTAssertEqual(error.code, "unauthorized")
            XCTAssertEqual(error.message, "The server didn't accept this phone. Scan the pairing QR code again.")
        }
    }
}

final class BoardLinkTests: XCTestCase {
    private func status(mode: String? = "abs_mouse", online: Bool = true, ble: Bool = true, run: String? = nil,
                        activeId: String? = "ph_i", you: String? = "ph_i") -> RigStatus {
        let phones = activeId.map { a in [
            RigStatus.RigPhone(id: "ph_a", name: "Pixel 8", platform: "android", active: a == "ph_a"),
            RigStatus.RigPhone(id: "ph_i", name: "iPhone", platform: "ios", active: a == "ph_i"),
        ] }
        return RigStatus(rigId: "rig_01", activeRunId: run, bridge: .init(online: online, mode: mode, bleConnected: ble),
                         phone: .init(online: true), phones: phones, you: you)
    }

    func testConnectedOnlyWhenActiveOnlineBleAndMouse() {
        XCTAssertEqual(BoardLink(status()), BoardLink(holdsBoard: true, connected: true, otherPhoneName: nil, busy: false, boardOnline: true))
        XCTAssertFalse(BoardLink(status(mode: "touch")).connected)       // still restarting from Android's mode
        XCTAssertFalse(BoardLink(status(online: false)).connected)
        XCTAssertFalse(BoardLink(status(ble: false)).connected)
        XCTAssertTrue(BoardLink(status(ble: false)).holdsBoard)
    }

    func testBoardOnTheOtherPhone() {
        let link = BoardLink(status(mode: "touch", run: "run_1", activeId: "ph_a"))
        XCTAssertFalse(link.holdsBoard)
        XCTAssertFalse(link.connected)
        XCTAssertEqual(link.otherPhoneName, "Pixel 8")
        XCTAssertTrue(link.busy)
    }

    func testWithoutYouTheRigsOnlyIPhoneIsThisOne() {
        XCTAssertTrue(BoardLink(status(you: nil)).holdsBoard)
        XCTAssertFalse(BoardLink(status(activeId: "ph_a", you: nil)).holdsBoard)
    }

    func testOlderHubWithoutPhonesMeansThisPhoneHoldsTheBoard() throws {
        let s = try AppApiClient.decode(try Fixtures.data("RigStatus.online.json"), status: 200)
        let link = BoardLink(s)
        XCTAssertTrue(link.holdsBoard)
        XCTAssertFalse(link.connected)  // the fixture's board is in touch mode
        XCTAssertNil(link.otherPhoneName)
    }
}

/// Serves canned responses to a URLSession and remembers the last request.
final class StubProtocol: URLProtocol, @unchecked Sendable {
    typealias Handler = @Sendable (URLRequest) -> (Int, String)
    private static let lock = NSLock()
    nonisolated(unsafe) private static var handler: Handler?
    nonisolated(unsafe) private static var last: URLRequest?

    static var lastRequest: URLRequest? { lock.withLock { last } }
    static func respond(_ h: @escaping Handler) { lock.withLock { handler = h; last = nil } }

    static func session() -> URLSession {
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [StubProtocol.self]
        return URLSession(configuration: c)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let h = Self.lock.withLock { Self.last = request; return Self.handler }
        let (code, body) = h?(request) ?? (500, "")
        let res = HTTPURLResponse(url: request.url!, statusCode: code, httpVersion: "HTTP/1.1",
                                  headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: res, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
