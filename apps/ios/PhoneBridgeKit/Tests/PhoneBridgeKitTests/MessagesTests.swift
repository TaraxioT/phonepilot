import XCTest
@testable import PhoneBridgeKit

final class MessagesTests: XCTestCase {
    private func roundTrip<T: Codable>(_ type: T.Type, _ name: String, file: StaticString = #filePath, line: UInt = #line) throws {
        let data = try Fixtures.data(name)
        let decoded = try JSONDecoder().decode(T.self, from: data)
        let encoded = try JSONEncoder().encode(decoded)
        let a = try JSONSerialization.jsonObject(with: data) as! NSDictionary
        let b = try JSONSerialization.jsonObject(with: encoded) as! NSDictionary
        XCTAssertEqual(a, b, "\(name) did not round-trip", file: file, line: line)
    }

    func testMessagesRoundTripFixtures() throws {
        let cases: [(String, (String) throws -> Void)] = [
            ("PhoneHello", { try self.roundTrip(PhoneHello.self, $0) }),
            ("FrameRequest", { try self.roundTrip(FrameRequest.self, $0) }),
            ("FrameResponse", { try self.roundTrip(FrameResponse.self, $0) }),
            ("FrameError", { try self.roundTrip(FrameError.self, $0) }),
            ("PhoneAck", { try self.roundTrip(PhoneAck.self, $0) }),
            ("ClipboardSet", { try self.roundTrip(ClipboardSet.self, $0) }),
        ]
        var seen = 0
        for (prefix, check) in cases {
            for name in try Fixtures.names(prefix: prefix) { try check(name); seen += 1 }
        }
        XCTAssertGreaterThanOrEqual(seen, 8)
    }

    func testInvalidFixturesRejected() throws {
        let cases: [(String, (Data) throws -> Void)] = [
            ("PhoneHello", { _ = try JSONDecoder().decode(PhoneHello.self, from: $0) }),
            ("FrameRequest", { _ = try JSONDecoder().decode(FrameRequest.self, from: $0) }),
            ("FrameResponse", { _ = try JSONDecoder().decode(FrameResponse.self, from: $0) }),
            ("ClipboardSet", { _ = try JSONDecoder().decode(ClipboardSet.self, from: $0) }),
        ]
        var seen = 0
        for (prefix, decode) in cases {
            for name in try Fixtures.names(prefix: prefix, invalid: true) {
                XCTAssertThrowsError(try decode(Fixtures.data(name)), name)
                seen += 1
            }
        }
        XCTAssertEqual(seen, 4)
    }

    func testFrameRequestDefaults() throws {
        let r = try JSONDecoder().decode(FrameRequest.self, from: Data(#"{"t":"frame_req","id":"a"}"#.utf8))
        XCTAssertEqual(r, FrameRequest(id: "a"))
        XCTAssertEqual(r.maxSide, 1024); XCTAssertEqual(r.quality, 0.7); XCTAssertTrue(r.ocr)
        XCTAssertTrue(r.a11y); XCTAssertEqual(r.settleMs, 300)  // contracts FrameOptions: a11y defaults to true; XCTAssertNil(r.findPointer)
    }

    func testFrameRequestRequiresId() {
        XCTAssertThrowsError(try JSONDecoder().decode(FrameRequest.self, from: Data(#"{"t":"frame_req"}"#.utf8)))
        XCTAssertThrowsError(try JSONDecoder().decode(FrameRequest.self, from: Data(#"{"t":"frame","id":"a"}"#.utf8)))
    }

    func testPointerAbsentNullAndValueAreDistinct() throws {
        func json(_ p: NormPoint??) throws -> String {
            let r = FrameResponse(id: "a", ts: 1, w: 1, h: 1, jpegB64: "", ocr: [], pointer: p)
            return String(data: try JSONEncoder().encode(r), encoding: .utf8)!
        }
        XCTAssertFalse(try json(.none).contains("pointer"))
        XCTAssertTrue(try json(.some(nil)).contains(#""pointer":null"#))
        XCTAssertTrue(try json(.some(NormPoint(x: 0.5, y: 0.25))).contains(#""pointer":{"#))
    }

    func testFrameResponseOptionalContractFieldsRoundTrip() throws {
        // contracts/src/phone.ts: A11yNode.checked/selected/focused/disabled and FrameResponse.fg/hidden.
        let json = #"""
        {"t":"frame","id":"f1","ts":1731600000000,"w":1080,"h":2400,"jpegB64":"","ocr":[],
         "a11y":[{"id":"n1","cls":"android.widget.Switch","clickable":true,"editable":false,"x":0.1,"y":0.2,"w":0.3,"h":0.05,
                  "checked":true,"selected":false,"focused":true,"disabled":false},
                 {"id":"n2","text":"OK","cls":"android.widget.Button","clickable":true,"editable":false,"x":0,"y":0,"w":1,"h":1}],
         "fg":"com.example.bank","hidden":true}
        """#
        let data = Data(json.utf8)
        let r = try JSONDecoder().decode(FrameResponse.self, from: data)
        XCTAssertEqual(r.fg, "com.example.bank")
        XCTAssertEqual(r.hidden, true)
        let n1 = try XCTUnwrap(r.a11y?.first)
        XCTAssertEqual(n1.checked, true); XCTAssertEqual(n1.selected, false)
        XCTAssertEqual(n1.focused, true); XCTAssertEqual(n1.disabled, false)
        let n2 = try XCTUnwrap(r.a11y?.last)
        XCTAssertNil(n2.checked); XCTAssertNil(n2.selected); XCTAssertNil(n2.focused); XCTAssertNil(n2.disabled)
        let a = try JSONSerialization.jsonObject(with: data) as! NSDictionary
        let b = try JSONSerialization.jsonObject(with: JSONEncoder().encode(r)) as! NSDictionary
        XCTAssertEqual(a, b)
    }

    func testFrameResponseOmitsAbsentOptionalFields() throws {
        let r = FrameResponse(id: "a", ts: 1, w: 1, h: 1, jpegB64: "", ocr: [],
                              a11y: [A11yNode(id: "n", cls: "c", clickable: false, editable: false, x: 0, y: 0, w: 1, h: 1)])
        let text = String(data: try JSONEncoder().encode(r), encoding: .utf8)!
        for key in ["fg", "hidden", "checked", "selected", "focused", "disabled"] {
            XCTAssertFalse(text.contains("\"\(key)\""), key)
        }
    }

    func testFrameResponseFgLimit() throws {
        func frame(_ fg: String) -> Data {
            Data(#"{"t":"frame","id":"a","ts":1,"w":1,"h":1,"jpegB64":"","ocr":[],"fg":"\#(fg)"}"#.utf8)
        }
        XCTAssertNoThrow(try JSONDecoder().decode(FrameResponse.self, from: frame(String(repeating: "a", count: 200))))
        XCTAssertThrowsError(try JSONDecoder().decode(FrameResponse.self, from: frame(String(repeating: "a", count: 201))))
    }

    func testIncomingDispatch() {
        let req = Incoming.decode(String(data: try! Fixtures.data("FrameRequest.default.json"), encoding: .utf8)!)
        guard case .frameRequest(let r) = req else { return XCTFail("\(req)") }
        XCTAssertEqual(r.id, "01JCF8Z5Q7H3K9M2N4P6R8T0VW")
        guard case .clipboardSet(let c) = Incoming.decode(String(data: try! Fixtures.data("ClipboardSet.default.json"), encoding: .utf8)!) else {
            return XCTFail()
        }
        XCTAssertEqual(c.text, "Grüße 👋")
        XCTAssertEqual(Incoming.decode("pong"), .pong)
        guard case .unknown = Incoming.decode(#"{"t":"nope"}"#) else { return XCTFail() }
        guard case .unknown = Incoming.decode("garbage") else { return XCTFail() }
    }

    func testOutgoingTextIsCompactJson() throws {
        let text = try Outgoing.ack(PhoneAck(id: "x", ok: false)).text()
        XCTAssertEqual(try JSONSerialization.jsonObject(with: Data(text.utf8)) as! NSDictionary, ["t": "ack", "id": "x", "ok": false])
    }
}
