import XCTest
@testable import PhoneBridgeKit

final class SharedConfigTests: XCTestCase {
    private func makeConfig() -> (SharedConfig, MemorySecretStore, UserDefaults) {
        let suite = "test.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        let secrets = MemorySecretStore()
        return (SharedConfig(defaults: defaults, secrets: secrets), secrets, defaults)
    }

    func testEmptyByDefault() {
        XCTAssertNil(makeConfig().0.pairing)
    }

    func testSaveAndLoadKeepsTokenOutOfDefaults() throws {
        let (config, secrets, defaults) = makeConfig()
        let p = try PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fa.dev&r=rig_1&t=secret_tok")
        try config.save(p)
        XCTAssertEqual(config.pairing, p)
        XCTAssertEqual(secrets.read(SharedConfig.tokenKey), "secret_tok")
        let plist = defaults.dictionaryRepresentation().values.map { "\($0)" }.joined()
        XCTAssertFalse(plist.contains("secret_tok"))
    }

    func testClearRemovesEverything() throws {
        let (config, secrets, _) = makeConfig()
        try config.save(PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fa.dev&r=rig_1&t=tok"))
        try config.clear()
        XCTAssertNil(config.pairing)
        XCTAssertNil(secrets.read(SharedConfig.tokenKey))
    }

    func testMissingTokenMeansUnpaired() throws {
        let (config, secrets, _) = makeConfig()
        try config.save(PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fa.dev&r=rig_1&t=tok"))
        try secrets.write(SharedConfig.tokenKey, nil)
        XCTAssertNil(config.pairing)
    }

    func testNativeScreenIsSharedAndSurvivesUnpair() throws {
        let (config, _, _) = makeConfig()
        XCTAssertNil(config.nativeScreen)
        config.nativeScreen = .init(w: 1206, h: 2622)
        try config.clear()
        XCTAssertEqual(config.nativeScreen, .init(w: 1206, h: 2622))
    }
}
