import Foundation

/// The Keyboard's (Clicker's) Bluetooth name, every generation of it. Swift twin of contracts/src/device.ts
/// (`BLE_NAME_FW`, `TAPPET_NAME_FW`, `BLE_NAME_PREFIX`, `BLE_ADV_NAMES`, `BLE_NAME_PREFIXES`, `clickerIdFromName`,
/// `isClickerBleName`).
///
/// From fw 0.3.7 the full name is `Phonepilot Keyboard XXXX-<M>` (XXXX = last four hex digits of the address, M = the
/// mode's letter: T touch, A abs_mouse, R rel_mouse). The 31-byte advertisement has 18 bytes left for the name, so the
/// firmware shortens it at its last space that fits and advertises just `Phonepilot`; a scanner learns the full name
/// once it connects. Before: `Tappet Keyboard XXXX-<M>` (0.3.6, advertised as `Tappet Keyboard`), `Clicker-XXXX-<M>`
/// (0.3.0–0.3.5) and `PhoneBridge-XXXX-<M>` (older). Bonds are by address, so a bond made under an old name keeps working.
public enum ClickerBleName {
    /// First firmware with the `Phonepilot Keyboard` Bluetooth name (contracts BLE_NAME_FW).
    public static let renameFw = "0.3.7"
    /// First firmware with the `Tappet Keyboard` Bluetooth name, used only by 0.3.6 (contracts TAPPET_NAME_FW).
    public static let tappetFw = "0.3.6"
    /// The name's prefix from 0.3.7 (contracts BLE_NAME_PREFIX).
    public static let prefix = "Phonepilot Keyboard"
    /// The shortened names a Keyboard advertises without its id, newest first: 0.3.7+ `Phonepilot`, 0.3.6
    /// `Tappet Keyboard` (contracts BLE_ADV_NAMES).
    public static let advertisedNames = ["Phonepilot", "Tappet Keyboard"]
    /// Every prefix the name has had, newest first (contracts BLE_NAME_PREFIXES).
    public static let prefixes = ["Phonepilot Keyboard", "Tappet Keyboard", "Clicker", "PhoneBridge"]

    /// The advertised-name substrings the AccessorySetupKit picker looks for, one display item each (firmware LEDGER
    /// F-46: ASK needs a name substring besides the service UUID). 0.3.7+ advertises `Phonepilot`, 0.3.6
    /// `Tappet Keyboard`, 0.3.0–0.3.5 `Clicker-XXXX-<M>`; older firmware has no setup service, so it is never in the
    /// picker. Must equal `NSAccessorySetupBluetoothNames` in Info.plist / project.yml (ASK crashes on a name the plist
    /// doesn't list).
    public static let pickerSubstrings = ["Phonepilot", "Tappet Keyboard", "Clicker-"]

    /// The four-digit id in a Keyboard's Bluetooth name or hello name ("Phonepilot Keyboard F429-A", "Phonepilot Keyboard
    /// F429", "Tappet Keyboard F429-A", "Clicker-F429-T", "PhoneBridge-F429") → "F429" (upper case). nil for anything else,
    /// including the shortened advertised names "Phonepilot" and "Tappet Keyboard", which carry no id. Same rule as
    /// contracts' `clickerIdFromName`:
    /// `^(?:Phonepilot Keyboard|Tappet Keyboard|Clicker|PhoneBridge)[ _-]([0-9A-Fa-f]{4})(?:-[A-Za-z])?$` on the trimmed name.
    public static func id(from name: String?) -> String? {
        guard let name else { return nil }
        let n = Substring(name.trimmingCharacters(in: .whitespacesAndNewlines))
        for p in prefixes where n.hasPrefix(p) {
            var rest = n.dropFirst(p.count)
            guard let sep = rest.first, " _-".contains(sep) else { continue }
            rest = rest.dropFirst()
            let id = rest.prefix(4)
            guard id.count == 4, id.allSatisfy(\.isASCIIHexDigit) else { continue }
            let tail = rest.dropFirst(4)
            if tail.isEmpty { return id.uppercased() }
            if tail.count == 2, tail.first == "-", let m = tail.last, m.isASCII, m.isLetter { return id.uppercased() }
        }
        return nil
    }

    /// True when `name` is a Keyboard's Bluetooth name of any generation, full or shortened (contracts' `isClickerBleName`).
    public static func isKeyboard(_ name: String?) -> Bool {
        let n = name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return advertisedNames.contains(n) || id(from: n) != nil
    }

    /// The full Bluetooth name of the Keyboard with this id in the mode letter `mode`, as firmware `fw` names it.
    /// nil fw = older firmware (PhoneBridge-), like `fwAtLeast`.
    public static func full(id: String, mode: Character, fw: String?) -> String {
        let id = id.uppercased()
        if fwAtLeast(fw, renameFw) { return "\(prefix) \(id)-\(mode)" }
        if fwAtLeast(fw, tappetFw) { return "Tappet Keyboard \(id)-\(mode)" }
        if fwAtLeast(fw, ClickerFirmware.features) { return "Clicker-\(id)-\(mode)" }
        return "PhoneBridge-\(id)-\(mode)"
    }
}

private extension Character {
    var isASCIIHexDigit: Bool { isASCII && isHexDigit }
}
