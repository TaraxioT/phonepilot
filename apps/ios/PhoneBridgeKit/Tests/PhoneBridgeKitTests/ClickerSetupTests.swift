import XCTest
@testable import PhoneBridgeKit

final class ClickerSetupTests: XCTestCase {
    private func obj(_ d: Data) throws -> NSDictionary { try JSONSerialization.jsonObject(with: d) as! NSDictionary }

    func testCommandsMatchContractFixtures() throws {
        XCTAssertEqual(try obj(SetupCommand.claim(phoneId: "ph_01").json()), try obj(Fixtures.data("SetupCommand.claim.json")))
        XCTAssertEqual(try obj(SetupCommand.scanWifi.json()), try obj(Fixtures.data("SetupCommand.scan_wifi.json")))
        XCTAssertEqual(try obj(SetupCommand.setWifi(ssid: "HomeNet", password: "correct horse battery").json()),
                       try obj(Fixtures.data("SetupCommand.set_wifi.json")))
        XCTAssertEqual(try obj(SetupCommand.setServer(origin: "https://phonepilot.example.com", rigId: "rig_01J9Z3F2K8Q4W6E8R0T2Y4U6I8",
                                                      bridgeToken: "bt_9f8e7d6c5b4a39281706f5e4d3c2b1a0ffeeddccbbaa").json()),
                       try obj(Fixtures.data("SetupCommand.set_server.json")))
        // The origin goes out unescaped ("https://", not "https:\/\/") so it fits the 512-byte value.
        XCTAssertFalse(String(decoding: SetupCommand.setServer(origin: "https://a.dev", rigId: "r", bridgeToken: "t").json(), as: UTF8.self).contains("\\/"))
    }

    func testInvalidCommandFixturesAreRefusedBeforeWriting() throws {
        let empty = try obj(Fixtures.data("invalid/SetupCommand.empty_ssid.json"))
        XCTAssertFalse(SetupCommand.setWifi(ssid: empty["ssid"] as! String, password: "").isValid)
        let claim = try obj(Fixtures.data("invalid/SetupCommand.claim_empty.json"))
        XCTAssertFalse(SetupCommand.claim(phoneId: claim["phoneId"] as! String).isValid)
        XCTAssertFalse(SetupCommand.setWifi(ssid: String(repeating: "é", count: 17), password: "").isValid, "34 bytes")
        XCTAssertFalse(SetupCommand.setWifi(ssid: "a", password: String(repeating: "p", count: 64)).isValid)
        XCTAssertTrue(SetupCommand.setWifi(ssid: "Cafe Guest", password: "").isValid)
    }

    func testDecodesStatusFixtures() throws {
        let claimed = try XCTUnwrap(SetupStatus.decode(Fixtures.data("SetupStatus.claimed.json")))
        XCTAssertEqual(claimed.phoneId, "ph_01")
        XCTAssertTrue(claimed.online)
        XCTAssertTrue(claimed.wifiConnected)
        let failed = try XCTUnwrap(SetupStatus.decode(Fixtures.data("SetupStatus.wifi_failed.json")))
        XCTAssertEqual(failed.err, "wrong_password")
        XCTAssertNil(failed.rigId)
        XCTAssertNil(SetupStatus.decode(Data(#"{"fw":"0.3.0","mode":"tou"#.utf8)), "a cut-off notification reads as nil")
    }

    func testNetworkListAndPrompt() throws {
        let list = try XCTUnwrap(WifiNetworkList.decode(Fixtures.data("WifiNetworkList.default.json")))
        XCTAssertEqual(list.networks.map(\.bars), [4, 3, 1])
        let shuffled = Array(list.networks.reversed())
        let p = WifiPrompt.make(networks: shuffled, phoneSSID: "HomeNet-5G", error: nil)
        XCTAssertEqual(p.networks.first?.ssid, "HomeNet", "strongest first")
        XCTAssertEqual(p.preselected, "HomeNet-5G")
        XCTAssertFalse(p.isSecure("Cafe Guest"))
        XCTAssertTrue(p.isSecure("Hidden"))
        // The Clicker can't see this iPhone's network: don't preselect something it can't join.
        XCTAssertNil(WifiPrompt.make(networks: shuffled, phoneSSID: "Office", error: nil).preselected)
        // The scan failed: trust the iPhone.
        XCTAssertEqual(WifiPrompt.make(networks: [], phoneSSID: "Office", error: nil).preselected, "Office")
        XCTAssertNil(WifiPrompt.make(networks: shuffled, phoneSSID: nil, error: nil).preselected)
    }

    func testFailureWords() {
        XCTAssertEqual(ClickerSetupText.wifiFailure("wrong_password"), "Wrong Wi-Fi password. Check it and try again.")
        XCTAssertEqual(ClickerSetupText.wifiFailure("wifi_7"), "Wrong Wi-Fi password, or the network is out of reach.")
        XCTAssertEqual(ClickerSetupText.serverFailure(SetupStatus(fw: "0.3.0", mode: "touch", wifi: "connected", server: "unreachable",
                                                                  err: "dns", bleConnected: true)),
                       "The Phonepilot Keyboard can't find Phonepilot on this Wi-Fi. Check the network's internet connection.")
        XCTAssertEqual(ClickerSetupText.serverFailure(SetupStatus(fw: "0.3.0", mode: "touch", wifi: "connected", server: "auth_failed",
                                                                  bleConnected: true)),
                       "Phonepilot didn't accept the Phonepilot Keyboard. Try attaching it again.")
    }
}
