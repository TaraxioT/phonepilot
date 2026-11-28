import Foundation
import XCTest
@testable import PhoneBridgeKit

/// Same cases as contracts/test/schemas.test.ts "clickerIdFromName reads the id from every generation of the Bluetooth name".
final class ClickerNameTests: XCTestCase {
    func testIdFromEveryGenerationOfTheName() {
        XCTAssertEqual(ClickerBleName.id(from: "Phonepilot Keyboard F429-A"), "F429")
        XCTAssertEqual(ClickerBleName.id(from: "Phonepilot Keyboard f429"), "F429")
        XCTAssertEqual(ClickerBleName.id(from: "Tappet Keyboard F429-A"), "F429")
        XCTAssertEqual(ClickerBleName.id(from: "Tappet Keyboard f429"), "F429")
        XCTAssertEqual(ClickerBleName.id(from: "Clicker-3B9D-T"), "3B9D")
        XCTAssertEqual(ClickerBleName.id(from: "Clicker-3B9D"), "3B9D")
        XCTAssertEqual(ClickerBleName.id(from: "PhoneBridge-00AF-R"), "00AF")
        for no: String? in ["Phonepilot", "Phonepilot Keyboard", "Phonepilot Keyboard F4", "Phonepilot Keyboard F429-AB",
                            "Tappet Keyboard", "Office F429", "Clicker", "", nil] {
            XCTAssertNil(ClickerBleName.id(from: no), String(describing: no))
        }
        XCTAssertTrue(ClickerBleName.isKeyboard("Phonepilot"))  // the shortened name a 0.3.7+ Keyboard advertises
        XCTAssertTrue(ClickerBleName.isKeyboard("Tappet Keyboard"))  // the one a 0.3.6 Keyboard advertises
        XCTAssertTrue(ClickerBleName.isKeyboard("Phonepilot Keyboard F429-A"))
        XCTAssertTrue(ClickerBleName.isKeyboard("Tappet Keyboard F429-A"))
        XCTAssertTrue(ClickerBleName.isKeyboard("Clicker-F429-T"))
        XCTAssertFalse(ClickerBleName.isKeyboard("Magic Keyboard"))
    }

    func testRegexEdgesLikeTheContract() {
        // [ _-] separator, surrounding whitespace trimmed, a one-letter mode suffix only.
        XCTAssertEqual(ClickerBleName.id(from: "Clicker F429"), "F429")
        XCTAssertEqual(ClickerBleName.id(from: "Clicker_F429-a"), "F429")
        XCTAssertEqual(ClickerBleName.id(from: "  Phonepilot Keyboard 3B9D-A \n"), "3B9D")
        XCTAssertTrue(ClickerBleName.isKeyboard(" Phonepilot "))
        XCTAssertTrue(ClickerBleName.isKeyboard(" Tappet Keyboard "))
        for no: String in ["Phonepilot KeyboardF429", "Phonepilot Keyboard G429", "Phonepilot Keyboard F4290", "Phonepilot Keyboard F429-1",
                           "Phonepilot Keyboard F429-", "My Phonepilot Keyboard F429", "Clicker-F429 2", "Clicker--F429", "PhoneBridge",
                           "Phonepilot Keyboard", "Phonepilot Pro", "Tappet", "Phonepilot Keyboard F429-É"] {
            XCTAssertNil(ClickerBleName.id(from: no), no)
            XCTAssertFalse(ClickerBleName.isKeyboard(no), no)
        }
        XCTAssertFalse(ClickerBleName.isKeyboard(nil))
        XCTAssertFalse(ClickerBleName.isKeyboard(""))
    }

    func testConstantsMatchTheContract() {
        XCTAssertEqual(ClickerBleName.renameFw, "0.3.7")
        XCTAssertEqual(ClickerBleName.tappetFw, "0.3.6")
        XCTAssertEqual(ClickerBleName.prefix, "Phonepilot Keyboard")
        XCTAssertEqual(ClickerBleName.advertisedNames, ["Phonepilot", "Tappet Keyboard"])
        XCTAssertEqual(ClickerBleName.prefixes, ["Phonepilot Keyboard", "Tappet Keyboard", "Clicker", "PhoneBridge"])
    }

    func testFullNamePerFirmware() {
        XCTAssertEqual(ClickerBleName.full(id: "3b9d", mode: "A", fw: "0.3.7"), "Phonepilot Keyboard 3B9D-A")
        XCTAssertEqual(ClickerBleName.full(id: "3B9D", mode: "T", fw: "0.3.7-dev"), "Phonepilot Keyboard 3B9D-T")
        XCTAssertEqual(ClickerBleName.full(id: "3B9D", mode: "A", fw: "0.4.0"), "Phonepilot Keyboard 3B9D-A")
        XCTAssertEqual(ClickerBleName.full(id: "3b9d", mode: "A", fw: "0.3.6"), "Tappet Keyboard 3B9D-A")
        XCTAssertEqual(ClickerBleName.full(id: "3B9D", mode: "T", fw: "0.3.6-dev"), "Tappet Keyboard 3B9D-T")
        XCTAssertEqual(ClickerBleName.full(id: "3B9D", mode: "A", fw: "0.3.5"), "Clicker-3B9D-A")
        XCTAssertEqual(ClickerBleName.full(id: "3B9D", mode: "A", fw: "0.3.0"), "Clicker-3B9D-A")
        XCTAssertEqual(ClickerBleName.full(id: "3B9D", mode: "A", fw: "0.2.9"), "PhoneBridge-3B9D-A")
        XCTAssertEqual(ClickerBleName.full(id: "3B9D", mode: "A", fw: nil), "PhoneBridge-3B9D-A")
        // Every full name round-trips through the parser.
        for fw in ["0.2.0", "0.3.0", "0.3.6", "0.3.7"] {
            XCTAssertEqual(ClickerBleName.id(from: ClickerBleName.full(id: "00af", mode: "R", fw: fw)), "00AF")
        }
    }

    /// The picker finds every advertised form, and ASK needs every substring in NSAccessorySetupBluetoothNames.
    func testPickerSubstringsMatchAdvertisedNamesAndThePlist() throws {
        XCTAssertEqual(ClickerBleName.pickerSubstrings, ["Phonepilot", "Tappet Keyboard", "Clicker-"])
        let advertised = ["Phonepilot", "Phonepilot Keyboard 3B9D-A", "Tappet Keyboard", "Tappet Keyboard 3B9D-A", "Clicker-3B9D-A",
                          "Clicker-F429-T"]
        for name in advertised {
            XCTAssertEqual(ClickerBleName.pickerSubstrings.filter { name.contains($0) }.count, 1, name)
            XCTAssertTrue(ClickerBleName.isKeyboard(name), name)
        }
        XCTAssertFalse(ClickerBleName.pickerSubstrings.contains { "Magic Keyboard".contains($0) })

        let ios = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let data = try Data(contentsOf: ios.appendingPathComponent("PhoneBridge/Info.plist"))
        let plist = try XCTUnwrap(PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any])
        XCTAssertEqual(plist["NSAccessorySetupBluetoothNames"] as? [String], ClickerBleName.pickerSubstrings)
        XCTAssertEqual(plist["NSAccessorySetupBluetoothServices"] as? [String], ["7B1E0001-5A3C-4C8E-9F2A-3D6B8E1C4F00"])
        let yml = try String(contentsOf: ios.appendingPathComponent("project.yml"), encoding: .utf8)
        XCTAssertTrue(yml.contains("NSAccessorySetupBluetoothNames: [Phonepilot, Tappet Keyboard, Clicker-]"))
    }
}
