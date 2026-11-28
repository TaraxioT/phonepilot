import XCTest
@testable import PhoneBridgeKit

final class AppApiTests: XCTestCase {
    private let pairing = PairingPayload(origin: URL(string: "https://esp.example.dev")!, phoneId: "ph_01", token: "pt_secret")

    private func json(_ data: Data?) throws -> NSDictionary {
        try JSONSerialization.jsonObject(with: data ?? Data()) as! NSDictionary
    }

    // MARK: Requests

    func testEveryRouteSendsTheBearerTokenOnly() {
        let client = AppApiClient(pairing: pairing)
        for route in AppApiClient.Route.allCases {
            let r = client.request(route)
            XCTAssertEqual(r.value(forHTTPHeaderField: "Authorization"), "Bearer pt_secret", route.rawValue)
            XCTAssertNil(r.value(forHTTPHeaderField: "X-Rig-Id"), route.rawValue)
            XCTAssertNil(r.url?.query, route.rawValue)
            XCTAssertEqual("\(r.httpMethod!) \(r.url!.path)", route.rawValue)
        }
    }

    func testRoutesMatchTheContract() {
        // contracts/src/setup.ts APP_ROUTES
        XCTAssertEqual(AppApiClient.Route.allCases.map(\.rawValue).sorted(), [
            "GET /app/activity", "GET /app/status", "POST /app/attach", "POST /app/bridge-token", "POST /app/clickers", "POST /app/detach",
            "POST /app/setup-progress", "POST /app/share-prompt", "POST /app/test-tap", "POST /app/use-clicker",
        ])
    }

    func testClientsShareOneSession() {
        // The app makes a client per poll; each must not bring its own URLSession (new connection, never invalidated).
        XCTAssertTrue(AppApiClient(pairing: pairing).session === AppApiClient(pairing: pairing).session)
        XCTAssertTrue(AppApiClient(origin: pairing.origin, token: "x").session === AppApiClient.defaultSession)
    }

    func testGetHasNoBodyAndPostDefaultsToEmptyJson() {
        let client = AppApiClient(pairing: pairing)
        XCTAssertNil(client.request(.status).httpBody)
        let use = client.request(.useClicker)
        XCTAssertEqual(use.value(forHTTPHeaderField: "Content-Type"), "application/json")
        XCTAssertEqual(use.httpBody, Data("{}".utf8))
    }

    func testBodiesMatchContractFixtures() throws {
        XCTAssertEqual(try json(AppApiClient.encode(AttachClickerRequest(clickerId: "rig_01"))),
                       try json(Fixtures.data("AttachClickerRequest.default.json")))
        XCTAssertEqual(try json(AppApiClient.encode(SetupReport(.clickerWifi, .active))),
                       try json(Fixtures.data("SetupProgressRequest.default.json")))
        XCTAssertEqual(try json(AppApiClient.encode(SetupReport(.testTap, .failed, detail: "The Clicker didn't answer. Check it's on and near the phone."))),
                       try json(Fixtures.data("SetupProgressRequest.failed.json")))
        XCTAssertEqual(try json(AppApiClient.encode(AppTestTapRequest(x: 0.5, y: 0.5))), ["x": 0.5, "y": 0.5])
        XCTAssertEqual(try json(AppApiClient.encode(SharePromptRequest(.shown))), try json(Fixtures.data("SharePromptRequest.default.json")))
        XCTAssertEqual(try json(AppApiClient.encode(SharePromptRequest(.stopped))), ["state": "stopped"])
    }

    func testEverySetupStepIsInTheContract() throws {
        // A request with each step must be one the server's zod schema takes; the invalid fixture holds a bad one.
        let bad = try json(Fixtures.data("invalid/SetupProgressRequest.bad_step.json"))
        XCTAssertNil(SetupStep(rawValue: bad["step"] as? String ?? ""))
        XCTAssertEqual(SetupStep.allCases.map(\.rawValue), ["linked", "screen", "permissions", "clicker_found", "clicker_connected",
                                                         "clicker_wifi", "clicker_online", "test_tap", "ready"])
    }

    func testReportDetailIsCappedAt200() {
        XCTAssertEqual(SetupReport(.ready, .done, detail: String(repeating: "x", count: 250)).detail?.count, 200)
    }

    // MARK: Responses

    func testDecodesEveryRigStatusFixture() throws {
        let names = try Fixtures.names(prefix: "RigStatus")
        XCTAssertGreaterThanOrEqual(names.count, 4)
        for name in names { XCTAssertFalse(try AppApiClient.decode(Fixtures.data(name), status: 200).rigId.isEmpty, name) }
    }

    func testDecodesPhonesFirstStatus() throws {
        let s = try AppApiClient.decode(Fixtures.data("RigStatus.phones_first.json"), status: 200)
        XCTAssertEqual(s.you, "ph_01")
        XCTAssertEqual(s.me?.name, "iQOO")
        XCTAssertEqual(s.me?.clickerConnected, true)
        XCTAssertEqual(s.me?.setup?["linked"]?.state, "done")
        XCTAssertEqual(s.phones?[1].attach, "pending")
        XCTAssertEqual(s.clicker, RigStatus.Clicker(id: "rig_01", name: "Clicker F429", fw: "0.3.0",
                                                     features: .init(selectPhone: true, ui: true, iosAttach: true)))
        XCTAssertNil(s.servedElsewhere)
    }

    func testDecodesBringUpStatus() throws {
        // Unattended (2026-11-25): bringUp and phones[].screen/passcode/shareLearned are optional and read when present.
        let s = try AppApiClient.decode(Fixtures.data("RigStatus.bring_up.json"), status: 200)
        XCTAssertEqual(s.bringUp, RigStatus.BringUp(phoneId: "ph_01", step: "waking", startedAt: 1764086400000))
        XCTAssertTrue(s.bringingMeUp)
        XCTAssertEqual(s.me?.screen, "off")
        XCTAssertEqual(s.me?.passcode, true)
        XCTAssertEqual(s.me?.shareLearned, false)
        XCTAssertEqual(s.clicker?.name, "Clicker F429")
        // Older hubs: none of it.
        let old = try AppApiClient.decode(Fixtures.data("RigStatus.phones_first.json"), status: 200)
        XCTAssertNil(old.bringUp)
        XCTAssertFalse(old.bringingMeUp)
        XCTAssertNil(old.me?.shareLearned)
        // A bring-up of another phone isn't this one's.
        var other = s
        other.bringUp?.phoneId = "ph_02"
        XCTAssertFalse(other.bringingMeUp)
    }

    func testDecodesPhoneOnlyStatus() throws {
        let s = try AppApiClient.decode(Fixtures.data("RigStatus.phone_only.json"), status: 200)
        XCTAssertNil(s.clicker)
        XCTAssertEqual(s.me?.attach, nil)
        XCTAssertEqual(s.rigId, "phone:ph_03")
    }

    func testDecodesActivityAndNewClickerAndAcks() throws {
        XCTAssertNil(try AppApiClient.decode(AppActivity.self, Fixtures.data("AppActivity.idle.json"), status: 200).run)
        let working = try AppApiClient.decode(AppActivity.self, Fixtures.data("AppActivity.working.json"), status: 200)
        XCTAssertEqual(working.run?.step, 4)
        XCTAssertEqual(working.run?.status, "running")
        let fresh = try AppApiClient.decode(AppNewClickerResponse.self, Fixtures.data("AppNewClickerResponse.default.json"), status: 201)
        XCTAssertEqual(fresh.clickerId, "rig_02")
        XCTAssertEqual(fresh.origin, "https://esp-auto.mathew.workers.dev")
        XCTAssertTrue(try AppApiClient.decode(DeviceAck.self, Fixtures.data("DeviceAck.ok.json"), status: 200).ok)
        XCTAssertEqual(try AppApiClient.decode(DeviceAck.self, Fixtures.data("DeviceAck.error.json"), status: 200).err, "ble_disconnected")
    }

    func testDecodingToleratesUnknownFieldsAndValues() throws {
        let json = #"""
        {"rigId":"rig_01","paused":false,"activeRunId":null,"future":{"x":1},
         "bridge":{"online":true,"mode":"pen","bleConnected":true,"lastSeen":null,"rssi":-40},
         "phone":{"online":true,"platform":"ios","screen":{"w":1179,"h":2556},"lastSeen":1762880000000},
         "phones":[{"id":"ph_a","name":"Pixel","platform":"android","online":true,"active":true,"lastSeen":null,"extra":true,"attach":"later"}],
         "clicker":{"id":"rig_01","name":"Clicker","features":{"selectPhone":false,"ui":false,"iosAttach":false,"pen":true},"hw":{"led":"rgbw"}},
         "you":"ph_i"}
        """#
        let s = try AppApiClient.decode(Data(json.utf8), status: 200)
        XCTAssertEqual(s.bridge.mode, "pen")
        XCTAssertEqual(s.phones?.first?.attach, "later")
        XCTAssertEqual(s.servedElsewhere?.name, "Pixel")
        XCTAssertNil(s.me)
    }

    // MARK: Errors

    func testErrorsSayWhatHappenedAndWhatToDo() {
        func message(_ status: Int, _ body: String) -> String { AppApiClient.error(Data(body.utf8), status: status).message }
        XCTAssertEqual(message(401, #"{"error":"unauthorized","detail":"phone token required"}"#), AppApiError.removedMessage)
        XCTAssertEqual(message(409, #"{"error":"busy","detail":"A task is using this Phonepilot Keyboard. Stop it or wait for it to finish."}"#),
                       "A task is using this Phonepilot Keyboard. Stop it or wait for it to finish.")
        XCTAssertEqual(message(409, #"{"error":"conflict","detail":"Update the Clicker to 0.3.0 to switch between two iPhones (or two Android phones)."}"#),
                       "Update the Clicker to 0.3.0 to switch between two iPhones (or two Android phones).")
        XCTAssertEqual(message(409, #"{"error":"needs_clicker"}"#), "Attach a Phonepilot Keyboard so the AI can work on this phone.")
        XCTAssertEqual(message(404, #"{"error":"not_found","detail":"Clicker"}"#), "That Phonepilot Keyboard isn't in your account.")
        XCTAssertEqual(message(404, #"{"error":"not_found","detail":"POST /app/test-tap"}"#), "Phonepilot needs an update to do this.")
        XCTAssertEqual(message(503, #"{"error":"bridge_offline","detail":"bridge offline"}"#),
                       "The Phonepilot Keyboard is offline. Check that it is plugged in and on Wi-Fi, then try again.")
        XCTAssertEqual(message(502, "<html>"), "Something went wrong. Try again.")
        XCTAssertTrue(AppApiClient.error(Data(), status: 401).isRemoved)
        for word in ["rig", "board", "bridge", "hub", "token", "device"] {
            for e in ["unauthorized", "busy", "bridge_offline", "paused", "timeout", "network", "bad_response", "needs_clicker", "not_found"] {
                let words = AppApiError(code: e).message.lowercased().split(whereSeparator: { !$0.isLetter }).map(String.init)
                XCTAssertFalse(words.contains(word), "\(e) says \(word)")
            }
        }
    }

    // MARK: Over the wire

    func testAttachRoundTripThroughURLSession() async throws {
        StubProtocol.respond { _ in (200, String(decoding: try! Fixtures.data("RigStatus.phones_first.json"), as: UTF8.self)) }
        let s = try await AppApiClient(pairing: pairing, session: StubProtocol.session()).attach(clickerId: "rig_01")
        let req = StubProtocol.lastRequest!
        XCTAssertEqual(req.httpMethod, "POST")
        XCTAssertEqual(req.url?.path, "/app/attach")
        XCTAssertEqual(try json(StubProtocol.lastBody), ["clickerId": "rig_01"])
        XCTAssertEqual(s.clicker?.name, "Clicker F429")
    }

    func testSetupProgressAcceptsNoContent() async throws {
        StubProtocol.respond { _ in (204, "") }
        try await AppApiClient(pairing: pairing, session: StubProtocol.session()).setupProgress(SetupReport(.screen, .done))
        XCTAssertEqual(try json(StubProtocol.lastBody), ["step": "screen", "state": "done"])
    }

    func testSharePromptOverTheWire() async throws {
        StubProtocol.respond { _ in (204, "") }
        try await AppApiClient(pairing: pairing, session: StubProtocol.session()).sharePrompt(.shown)
        XCTAssertEqual(StubProtocol.lastRequest?.httpMethod, "POST")
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/app/share-prompt")
        XCTAssertEqual(StubProtocol.lastRequest?.value(forHTTPHeaderField: "Authorization"), "Bearer pt_secret")
        XCTAssertEqual(try json(StubProtocol.lastBody), ["state": "shown"])
    }

    func testRemovedPhoneOverTheWire() async {
        StubProtocol.respond { _ in (401, #"{"error":"unauthorized","detail":"phone token required"}"#) }
        do {
            _ = try await AppApiClient(pairing: pairing, session: StubProtocol.session()).status()
            XCTFail("expected an error")
        } catch {
            XCTAssertTrue(error.isRemoved)
            XCTAssertEqual(error.message, "This phone was removed. Scan a new code to link it again.")
        }
    }
}

/// Serves canned responses to a URLSession and remembers the last request and its body.
final class StubProtocol: URLProtocol, @unchecked Sendable {
    typealias Handler = @Sendable (URLRequest) -> (Int, String)
    private static let lock = NSLock()
    nonisolated(unsafe) private static var handler: Handler?
    nonisolated(unsafe) private static var last: URLRequest?
    nonisolated(unsafe) private static var body: Data?

    static var lastRequest: URLRequest? { lock.withLock { last } }
    static var lastBody: Data? { lock.withLock { body } }
    static func respond(_ h: @escaping Handler) { lock.withLock { handler = h; last = nil; body = nil } }

    static func session() -> URLSession {
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [StubProtocol.self]
        return URLSession(configuration: c)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        // URLSession moves the body into a stream before a protocol sees it.
        var data = request.httpBody
        if data == nil, let stream = request.httpBodyStream {
            stream.open()
            var buf = [UInt8](repeating: 0, count: 4096)
            var out = Data()
            while stream.hasBytesAvailable { let n = stream.read(&buf, maxLength: buf.count); if n <= 0 { break }; out.append(buf, count: n) }
            stream.close()
            data = out
        }
        let h = Self.lock.withLock { Self.last = request; Self.body = data; return Self.handler }
        let (code, body) = h?(request) ?? (500, "")
        let res = HTTPURLResponse(url: request.url!, statusCode: code, httpVersion: "HTTP/1.1",
                                  headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: res, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
