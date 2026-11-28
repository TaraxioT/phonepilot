import Foundation

// The Clicker's Bluetooth setup service (contracts/src/setup.ts, firmware LEDGER F-27…F-33, F-39, F-46): JSON values on
// three characteristics of one GATT service, every one of them behind an encrypted (bonded) link.

public enum SetupUUID {
    public static let service = "7b1e0001-5a3c-4c8e-9f2a-3d6b8e1c4f00"
    /// read + notify: SetupStatus.
    public static let status = "7b1e0002-5a3c-4c8e-9f2a-3d6b8e1c4f00"
    /// read + notify: WifiNetworkList, refreshed after each scan_wifi.
    public static let networks = "7b1e0003-5a3c-4c8e-9f2a-3d6b8e1c4f00"
    /// write with response: SetupCommand.
    public static let control = "7b1e0004-5a3c-4c8e-9f2a-3d6b8e1c4f00"
    public static let maxValueBytes = 512
}

/// A command written to `control`.
public enum SetupCommand: Equatable, Sendable {
    case scanWifi
    /// Empty password = open network.
    case setWifi(ssid: String, password: String)
    case setServer(origin: String, rigId: String, bridgeToken: String)
    case reboot
    case forget
    /// fw ≥ 0.3.0: this bonded link is phone `phoneId`. Older firmware rejects it with ATT 0x13, which is fine.
    case claim(phoneId: String)

    /// The JSON the Clicker parses (keys sorted, so it is stable for tests).
    public func json() -> Data {
        var o: [String: String]
        switch self {
        case .scanWifi: o = ["op": "scan_wifi"]
        case .setWifi(let ssid, let password): o = ["op": "set_wifi", "ssid": ssid, "password": password]
        case .setServer(let origin, let rigId, let token): o = ["op": "set_server", "origin": origin, "rigId": rigId, "bridgeToken": token]
        case .reboot: o = ["op": "reboot"]
        case .forget: o = ["op": "forget"]
        case .claim(let phoneId): o = ["op": "claim", "phoneId": phoneId]
        }
        return (try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys, .withoutEscapingSlashes])) ?? Data()
    }

    /// The firmware checks SSID ≤ 32 bytes and password ≤ 63 bytes (F-29); refuse before writing.
    public var isValid: Bool {
        switch self {
        case .setWifi(let ssid, let password):
            let s = ssid.utf8.count, p = password.utf8.count
            return s >= 1 && s <= 32 && p <= 63
        case .claim(let id): return !id.isEmpty && id.utf16.count <= 40
        default: return json().count <= SetupUUID.maxValueBytes
        }
    }
}

/// `status` characteristic.
public struct SetupStatus: Codable, Equatable, Sendable {
    public var fw: String
    /// touch | abs_mouse | rel_mouse
    public var mode: String
    /// unset | connecting | connected | failed
    public var wifi: String
    public var ssid: String?
    public var ip: String?
    public var rssi: Int?
    /// unset | connecting | online | auth_failed | unreachable
    public var server: String
    public var rigId: String?
    public var err: String?
    public var bleConnected: Bool
    /// fw ≥ 0.3.0: the phone this link is claimed as.
    public var phoneId: String?

    public init(fw: String, mode: String, wifi: String, ssid: String? = nil, ip: String? = nil, rssi: Int? = nil,
                server: String, rigId: String? = nil, err: String? = nil, bleConnected: Bool, phoneId: String? = nil) {
        self.fw = fw; self.mode = mode; self.wifi = wifi; self.ssid = ssid; self.ip = ip; self.rssi = rssi
        self.server = server; self.rigId = rigId; self.err = err; self.bleConnected = bleConnected; self.phoneId = phoneId
    }

    public var wifiConnected: Bool { wifi == "connected" }
    public var online: Bool { server == "online" }
    public var serverFailed: Bool { server == "auth_failed" || server == "unreachable" }

    /// A notification larger than the MTU arrives cut off (F-30): nil means "read the characteristic instead".
    public static func decode(_ data: Data) -> SetupStatus? { try? JSONDecoder().decode(SetupStatus.self, from: data) }
}

public struct WifiNetwork: Codable, Equatable, Hashable, Sendable {
    public var ssid: String
    public var rssi: Int
    public var secure: Bool
    public init(ssid: String, rssi: Int, secure: Bool) { self.ssid = ssid; self.rssi = rssi; self.secure = secure }

    /// 1–4 bars for the list.
    public var bars: Int { rssi >= -55 ? 4 : rssi >= -67 ? 3 : rssi >= -78 ? 2 : 1 }
}

public struct WifiNetworkList: Codable, Equatable, Sendable {
    public var networks: [WifiNetwork]
    public init(networks: [WifiNetwork]) { self.networks = networks }
    public static func decode(_ data: Data) -> WifiNetworkList? { try? JSONDecoder().decode(WifiNetworkList.self, from: data) }
}

/// What the Wi-Fi sheet shows: the Clicker's scan (strongest first), the network to preselect, and the last failure.
public struct WifiPrompt: Equatable, Sendable {
    public var networks: [WifiNetwork]
    /// This iPhone's own network when iOS tells the app (then only the password is asked).
    public var preselected: String?
    public var error: String?
    public init(networks: [WifiNetwork], preselected: String?, error: String?) {
        self.networks = networks; self.preselected = preselected; self.error = error
    }

    /// The network to preselect: this iPhone's network when known and either seen by the Clicker or not scanned at all.
    public static func make(networks: [WifiNetwork], phoneSSID: String?, error: String?) -> WifiPrompt {
        let sorted = networks.sorted { $0.rssi > $1.rssi }
        let pre = phoneSSID.flatMap { ssid in sorted.isEmpty || sorted.contains { $0.ssid == ssid } ? ssid : nil }
        return WifiPrompt(networks: sorted, preselected: pre, error: error)
    }

    /// Whether `ssid` needs a password (unknown networks are assumed secure).
    public func isSecure(_ ssid: String) -> Bool { networks.first { $0.ssid == ssid }?.secure ?? true }
}

/// Plain words for the Clicker's own failure codes (F-31, F-32).
public enum ClickerSetupText {
    /// The other way to give a Clicker its Wi-Fi and server settings ("either side", 2026-11-25): shown with the Wi-Fi
    /// step and under a failed Wi-Fi or online step. Same sentence as the Android app.
    public static let onComputer =
        "You can also set this Phonepilot Keyboard up on the computer: plug it in with a USB cable, open Phonepilot and choose Attach Phonepilot Keyboard."

    public static func wifiFailure(_ err: String?) -> String {
        switch err {
        case "wrong_password": "Wrong Wi-Fi password. Check it and try again."
        case "no_ap": "The Phonepilot Keyboard can't find that network. Move it closer, or pick another network."
        case "timeout": "The Phonepilot Keyboard couldn't join that network. Check the password and try again."
        case "lost": "The Phonepilot Keyboard lost the Wi-Fi. Move it closer to the router and try again."
        default: "Wrong Wi-Fi password, or the network is out of reach."
        }
    }

    public static func serverFailure(_ status: SetupStatus) -> String {
        if status.server == "auth_failed" { return "Phonepilot didn't accept the Phonepilot Keyboard. Try attaching it again." }
        switch status.err {
        case "dns": return "The Phonepilot Keyboard can't find Phonepilot on this Wi-Fi. Check the network's internet connection."
        case "tls": return "The Phonepilot Keyboard can't open a secure connection to Phonepilot. Check the Wi-Fi's internet connection."
        default: return "The Phonepilot Keyboard can't reach Phonepilot. Check the Wi-Fi."
        }
    }
}
