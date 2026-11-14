import XCTest
@testable import PhoneBridgeKit

final class PairingPayloadTests: XCTestCase {
    // MARK: New forms (p=)

    func testParsesNewWebLink() throws {
        let link = try PairingLink.parse("https://esp-auto.example.workers.dev/pair#p=ph_02&t=pt_example")
        XCTAssertEqual(link.form, .web)
        XCTAssertEqual(link.payload.origin.absoluteString, "https://esp-auto.example.workers.dev")
        XCTAssertEqual(link.payload.phoneId, "ph_02")
        XCTAssertEqual(link.payload.token, "pt_example")
    }

    func testParsesNewCustomScheme() throws {
        let link = try PairingLink.parse("phonebridge://pair?u=https%3A%2F%2Fesp-auto.example.workers.dev&p=ph_02&t=pt_example")
        XCTAssertEqual(link.form, .customScheme)
        XCTAssertEqual(link.payload, PairingPayload(origin: URL(string: "https://esp-auto.example.workers.dev")!, phoneId: "ph_02", token: "pt_example"))
    }

    func testContractFixtureLinksParse() throws {
        let obj = try JSONSerialization.jsonObject(with: Fixtures.data("CreatePhoneResponse.default.json")) as! [String: Any]
        let web = try PairingLink.parse(obj["pairingLink"] as! String)
        let custom = try PairingLink.parse(obj["phonePairingUri"] as! String)
        XCTAssertEqual(web.payload.phoneId, obj["phoneId"] as? String)
        XCTAssertEqual(web.payload.token, obj["phoneToken"] as? String)
        XCTAssertEqual(web.payload, custom.payload)
        // The fixture is our own server: both forms link without asking.
        XCTAssertTrue(web.linksWithoutConfirm(linkedOrigin: nil))
        XCTAssertTrue(custom.linksWithoutConfirm(linkedOrigin: nil))
    }

    // MARK: Old forms (r=)

    func testOldLinksStillParseWithoutAPhoneId() throws {
        let obj = try JSONSerialization.jsonObject(with: Fixtures.data("AddPhoneResponse.default.json")) as! [String: Any]
        let web = try PairingPayload.parse(obj["pairingLink"] as! String)
        let custom = try PairingPayload.parse(obj["phonePairingUri"] as! String)
        XCTAssertNil(web.phoneId)
        XCTAssertEqual(web.token, "pt_example")
        XCTAssertEqual(web, custom)
        XCTAssertEqual(try PairingPayload.parse("https://a.dev/pair#r=rig_02&t=tok").token, "tok")
    }

    func testPhoneIdWinsWhenBothAreThere() throws {
        XCTAssertEqual(try PairingPayload.parse("https://a.dev/pair#r=rig&p=ph_1&t=t").phoneId, "ph_1")
    }

    // MARK: Rejections

    func testRejectsWrongScheme() {
        XCTAssertThrowsError(try PairingPayload.parse("ftp://pair?u=https%3A%2F%2Fa.dev&p=p&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .wrongScheme)
        }
        XCTAssertThrowsError(try PairingPayload.parse("https://pair?u=https%3A%2F%2Fa.dev&p=p&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .notPairLink)
        }
        XCTAssertThrowsError(try PairingPayload.parse("phonebridge://other?u=https%3A%2F%2Fa.dev&p=p&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .notPairLink)
        }
    }

    func testRejectsMissingFields() {
        XCTAssertThrowsError(try PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fa.dev&p=p")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .missingField("t"))
        }
        XCTAssertThrowsError(try PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fa.dev&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .missingField("p"))
        }
        XCTAssertThrowsError(try PairingPayload.parse("phonebridge://pair?p=p&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .missingField("u"))
        }
        XCTAssertThrowsError(try PairingPayload.parse("https://a.dev/pair#p=&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .missingField("p"))
        }
        // The token must stay out of the query (it would reach the server).
        XCTAssertThrowsError(try PairingPayload.parse("https://a.dev/pair?p=p&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .missingField("t"))
        }
    }

    func testRejectsInsecureAndOddOrigins() {
        XCTAssertThrowsError(try PairingPayload.parse("phonebridge://pair?u=http%3A%2F%2Fa.dev&p=p&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .insecureOrigin)
        }
        XCTAssertThrowsError(try PairingPayload.parse("http://a.dev/pair#p=p&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .insecureOrigin)
        }
        XCTAssertThrowsError(try PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fa.dev%2Fapi&p=p&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .invalidOrigin)
        }
        XCTAssertThrowsError(try PairingPayload.parse("https://evil@a.dev/pair#p=p&t=t")) {
            XCTAssertEqual($0 as? PairingPayload.ParseError, .invalidOrigin)
        }
        for uri in ["https://a.dev/#p=p&t=t", "https://a.dev/pairing#p=p&t=t", "https://a.dev/app/pair#p=p&t=t"] {
            XCTAssertThrowsError(try PairingPayload.parse(uri), uri) {
                XCTAssertEqual($0 as? PairingPayload.ParseError, .notPairLink)
            }
        }
    }

    // MARK: Normalising

    func testOriginIsSchemeHostAndPortOnly() throws {
        XCTAssertEqual(try PairingPayload.parse("  HTTPS://A.dev:8443/pair/#t=t&p=p  ").origin.absoluteString, "https://a.dev:8443")
        XCTAssertEqual(try PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fa.dev%3A8443%2F&p=p&t=t").origin.absoluteString,
                       "https://a.dev:8443")
        XCTAssertEqual(try PairingPayload.parse("https://a.dev:443/pair#p=p&t=t").origin.absoluteString, "https://a.dev")
    }

    func testFragmentValuesAreDecoded() throws {
        let p = try PairingPayload.parse("https://a.dev/pair#p=ph%2001&t=a%2Bb%3D")
        XCTAssertEqual(p.phoneId, "ph 01")
        XCTAssertEqual(p.token, "a+b=")
    }

    func testLoopbackHttpOnlyWhenAllowed() throws {
        XCTAssertThrowsError(try PairingPayload.parse("http://localhost:8787/pair#p=p&t=t"))
        let p = try PairingPayload.parse("http://localhost:8787/pair#p=p&t=t", allowInsecureLoopback: true)
        XCTAssertEqual(p.origin.absoluteString, "http://localhost:8787")
        XCTAssertEqual(p.phoneSocketURL.absoluteString, "ws://localhost:8787/ws/phone")
        XCTAssertThrowsError(try PairingPayload.parse("http://a.dev/pair#p=p&t=t", allowInsecureLoopback: true))
    }

    func testSocketUrlCarriesNoRigOrPhone() throws {
        let p = try PairingPayload.parse("https://a.dev/pair#p=ph_1&t=t")
        XCTAssertEqual(p.phoneSocketURL.absoluteString, "wss://a.dev/ws/phone")
    }

    // MARK: Who links without asking

    func testOwnOriginLinksWithoutConfirmInEitherForm() throws {
        let web = try PairingLink.parse("https://ESP-AUTO.mathew.workers.dev/pair#p=p&t=t")
        let custom = try PairingLink.parse("phonebridge://pair?u=https%3A%2F%2Fesp-auto.mathew.workers.dev&p=p&t=t")
        XCTAssertTrue(web.linksWithoutConfirm(linkedOrigin: nil))
        XCTAssertTrue(custom.linksWithoutConfirm(linkedOrigin: nil))
    }

    func testTheOriginAlreadyLinkedLinksWithoutConfirm() throws {
        let linked = URL(string: "https://staging.example.dev")!
        let custom = try PairingLink.parse("phonebridge://pair?u=https%3A%2F%2Fstaging.example.dev&p=p&t=t2")
        XCTAssertTrue(custom.linksWithoutConfirm(linkedOrigin: linked))
        XCTAssertFalse(custom.linksWithoutConfirm(linkedOrigin: nil))
    }

    func testUnknownOriginsAsk() throws {
        let linked = URL(string: "https://esp-auto.mathew.workers.dev")!
        XCTAssertFalse(try PairingLink.parse("https://other.workers.dev/pair#p=p&t=t").linksWithoutConfirm(linkedOrigin: linked))
        XCTAssertFalse(try PairingLink.parse("phonebridge://pair?u=https%3A%2F%2Fother.workers.dev&p=p&t=t").linksWithoutConfirm(linkedOrigin: linked))
        // Another port is another origin.
        XCTAssertFalse(try PairingLink.parse("https://esp-auto.mathew.workers.dev:8443/pair#p=p&t=t").linksWithoutConfirm(linkedOrigin: nil))
    }

    func testSameLinkIsOriginAndToken() throws {
        let a = try PairingPayload.parse("https://a.dev/pair#p=ph_1&t=t")
        XCTAssertTrue(a.isSameLink(as: try PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fa.dev&r=rig&t=t")))
        XCTAssertFalse(a.isSameLink(as: try PairingPayload.parse("https://a.dev/pair#p=ph_1&t=t2")))
        XCTAssertFalse(a.isSameLink(as: nil))
    }
}
