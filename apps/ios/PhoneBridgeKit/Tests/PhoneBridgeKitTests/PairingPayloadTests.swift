import XCTest
@testable import PhoneBridgeKit

final class PairingPayloadTests: XCTestCase {
    func testParsesValidUri() throws {
        let p = try PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fesp-auto.example.workers.dev&r=rig_02&t=pt_example")
        XCTAssertEqual(p.origin.absoluteString, "https://esp-auto.example.workers.dev")
        XCTAssertEqual(p.rigId, "rig_02")
        XCTAssertEqual(p.token, "pt_example")
    }

    func testRejectsWrongScheme() {
        XCTAssertThrowsError(try PairingPayload.parse("https://pair?u=https%3A%2F%2Fa.dev&r=r&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .wrongScheme)
        }
        XCTAssertThrowsError(try PairingPayload.parse("phonebridge://other?u=https%3A%2F%2Fa.dev&r=r&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .notPairLink)
        }
    }

    func testRejectsHttpOrigin() {
        XCTAssertThrowsError(try PairingPayload.parse("phonebridge://pair?u=http%3A%2F%2Fa.dev&r=r&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .insecureOrigin)
        }
    }

    func testRejectsMissingFields() {
        XCTAssertThrowsError(try PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fa.dev&r=r")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .missingField("t"))
        }
        XCTAssertThrowsError(try PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fa.dev&r=&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .missingField("r"))
        }
    }

    func testRejectsOriginWithPathOrQuery() {
        XCTAssertThrowsError(try PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fa.dev%2Fapi&r=r&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .invalidOrigin)
        }
    }

    func testNormalizesTrailingSlashAndKeepsPort() throws {
        let p = try PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fa.dev%3A8443%2F&r=r&t=t")
        XCTAssertEqual(p.origin.absoluteString, "https://a.dev:8443")
    }

    func testPhoneSocketUrl() throws {
        let p = try PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fa.dev&r=rig%2001&t=t")
        XCTAssertEqual(p.phoneSocketURL.absoluteString, "wss://a.dev/ws/phone?rig=rig%2001")
    }

    func testContractFixtureUriParses() throws {
        let data = try Data(contentsOf: Fixtures.url("CreateRigResponse.default.json"))
        let obj = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        let p = try PairingPayload.parse(obj["phonePairingUri"] as! String)
        XCTAssertEqual(p.rigId, obj["rigId"] as? String)
        XCTAssertEqual(p.token, obj["phoneToken"] as? String)
    }
}
