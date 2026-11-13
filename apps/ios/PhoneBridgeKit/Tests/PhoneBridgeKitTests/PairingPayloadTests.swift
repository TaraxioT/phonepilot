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
        XCTAssertThrowsError(try PairingPayload.parse("ftp://pair?u=https%3A%2F%2Fa.dev&r=r&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .wrongScheme)
        }
        // https is a valid scheme now (the web link form), but only at /pair.
        XCTAssertThrowsError(try PairingPayload.parse("https://pair?u=https%3A%2F%2Fa.dev&r=r&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .notPairLink)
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

    // MARK: https://<origin>/pair#r=…&t=… (Universal Link)

    func testParsesWebLink() throws {
        let link = try PairingLink.parse("https://esp-auto.example.workers.dev/pair#r=rig_02&t=pt_example")
        XCTAssertEqual(link.form, .web)
        XCTAssertEqual(link.payload.origin.absoluteString, "https://esp-auto.example.workers.dev")
        XCTAssertEqual(link.payload.rigId, "rig_02")
        XCTAssertEqual(link.payload.token, "pt_example")
    }

    func testWebLinkOriginIsLinkSchemeHostAndPort() throws {
        let p = try PairingPayload.parse("  HTTPS://A.dev:8443/pair/#t=t&r=r  ")
        XCTAssertEqual(p.origin.absoluteString, "https://a.dev:8443")
        XCTAssertEqual(p.rigId, "r")
    }

    func testWebLinkDecodesFragmentValues() throws {
        let p = try PairingPayload.parse("https://a.dev/pair#r=rig%2001&t=a%2Bb%3D")
        XCTAssertEqual(p.rigId, "rig 01")
        XCTAssertEqual(p.token, "a+b=")
    }

    func testWebLinkRejectsOtherPaths() {
        for uri in ["https://a.dev/#r=r&t=t", "https://a.dev/pairing#r=r&t=t", "https://a.dev/app/pair#r=r&t=t"] {
            XCTAssertThrowsError(try PairingPayload.parse(uri), uri) {
                XCTAssertEqual($0 as? PairingPayload.ParseError, .notPairLink)
            }
        }
    }

    func testWebLinkRejectsHttp() {
        XCTAssertThrowsError(try PairingPayload.parse("http://a.dev/pair#r=r&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .insecureOrigin)
        }
    }

    func testWebLinkRequiresFieldsInFragment() {
        XCTAssertThrowsError(try PairingPayload.parse("https://a.dev/pair#r=r")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .missingField("t"))
        }
        XCTAssertThrowsError(try PairingPayload.parse("https://a.dev/pair#r=&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .missingField("r"))
        }
        // The token must stay out of the query (it would reach the server).
        XCTAssertThrowsError(try PairingPayload.parse("https://a.dev/pair?r=r&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .missingField("r"))
        }
    }

    func testWebLinkRejectsUserInfo() {
        XCTAssertThrowsError(try PairingPayload.parse("https://evil@a.dev/pair#r=r&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .invalidOrigin)
        }
    }

    func testLoopbackHttpOnlyWhenAllowed() throws {
        XCTAssertThrowsError(try PairingPayload.parse("http://localhost:8787/pair#r=r&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .insecureOrigin)
        }
        let p = try PairingPayload.parse("http://localhost:8787/pair#r=r&t=t", allowInsecureLoopback: true)
        XCTAssertEqual(p.origin.absoluteString, "http://localhost:8787")
        XCTAssertEqual(p.phoneSocketURL.absoluteString, "ws://localhost:8787/ws/phone?rig=r")
        let q = try PairingPayload.parse("phonebridge://pair?u=http%3A%2F%2F127.0.0.1%3A8787&r=r&t=t", allowInsecureLoopback: true)
        XCTAssertEqual(q.origin.absoluteString, "http://127.0.0.1:8787")
        XCTAssertThrowsError(try PairingPayload.parse("http://a.dev/pair#r=r&t=t", allowInsecureLoopback: true)) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .insecureOrigin)
        }
    }

    func testOnlyWebLinksFromKnownOriginsAreTrusted() throws {
        let known = [URL(string: "https://esp-auto.example.workers.dev")!]
        XCTAssertTrue(try PairingLink.parse("https://ESP-AUTO.example.workers.dev/pair#r=r&t=t").isTrusted(known: known))
        XCTAssertFalse(try PairingLink.parse("https://other.workers.dev/pair#r=r&t=t").isTrusted(known: known))
        XCTAssertFalse(try PairingLink.parse("https://esp-auto.example.workers.dev:8443/pair#r=r&t=t").isTrusted(known: known))
        // A custom-scheme link naming the known origin still asks: any page can fire one.
        let custom = try PairingLink.parse("phonebridge://pair?u=https%3A%2F%2Fesp-auto.example.workers.dev&r=r&t=t")
        XCTAssertEqual(custom.form, .customScheme)
        XCTAssertFalse(custom.isTrusted(known: known))
    }

    func testAppKnownOrigin() throws {
        XCTAssertTrue(try PairingLink.parse("https://esp-auto.mathew.workers.dev/pair#r=r&t=t").isTrusted())
    }

    func testContractFixturePairingLinkParses() throws {
        let data = try Data(contentsOf: Fixtures.url("CreateRigResponse.default.json"))
        let obj = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        let link = try PairingLink.parse(obj["pairingLink"] as! String)
        XCTAssertEqual(link.form, .web)
        XCTAssertEqual(link.payload.rigId, obj["rigId"] as? String)
        XCTAssertFalse(link.payload.token.isEmpty)
        // Both forms in the fixture name the same Worker.
        XCTAssertEqual(link.payload.origin, try PairingPayload.parse(obj["phonePairingUri"] as! String).origin)
    }
}
