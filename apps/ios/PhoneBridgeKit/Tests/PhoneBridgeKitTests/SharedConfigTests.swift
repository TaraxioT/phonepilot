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

    func testStartSharingWhenOpenedIsOnByDefaultAndPersists() {
        let (config, secrets, defaults) = makeConfig()
        XCTAssertTrue(config.autoShare)
        XCTAssertFalse(config.sharedOnce)
        config.autoShare = false
        config.sharedOnce = true
        // Another reader of the same App Group defaults (the next launch) sees both.
        let again = SharedConfig(defaults: defaults, secrets: secrets)
        XCTAssertFalse(again.autoShare)
        XCTAssertTrue(again.sharedOnce)
        again.autoShare = true
        XCTAssertTrue(config.autoShare)
    }

    func testTheExtensionMarksSharingAsDoneOnceConnected() {
        let (config, _, defaults) = makeConfig()
        let writer = BroadcastStatsWriter(defaults: defaults, probe: { 0 }, available: { nil }, logURL: nil)
        writer.started()
        writer.state(.connecting)
        XCTAssertFalse(config.sharedOnce)
        writer.state(.connected)
        XCTAssertTrue(config.sharedOnce)
        writer.state(.stopped)
        XCTAssertTrue(config.sharedOnce, "stays set after sharing ends")
    }

    func testSaveAndLoadKeepsTokenOutOfDefaults() throws {
        let (config, secrets, defaults) = makeConfig()
        let p = try PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fa.dev&p=ph_1&t=secret_tok")
        try config.save(p)
        XCTAssertEqual(config.pairing, p)
        XCTAssertEqual(secrets.read(SharedConfig.tokenKey), "secret_tok")
        let plist = defaults.dictionaryRepresentation().values.map { "\($0)" }.joined()
        XCTAssertFalse(plist.contains("secret_tok"))
    }

    func testOldLinkLearnsItsPhoneIdLater() throws {
        let (config, _, _) = makeConfig()
        try config.save(PairingPayload.parse("https://a.dev/pair#r=rig_1&t=tok"))
        XCTAssertNil(config.pairing?.phoneId)
        config.savePhoneId("ph_9")
        XCTAssertEqual(config.pairing, PairingPayload(origin: URL(string: "https://a.dev")!, phoneId: "ph_9", token: "tok"))
    }

    func testALinkStoredBeforePhonesFirstStillLoads() throws {
        // Older builds stored origin + rigId + token; the token is what matters now.
        let (config, secrets, defaults) = makeConfig()
        defaults.set("https://a.dev", forKey: SharedConfig.originKey)
        defaults.set("rig_1", forKey: SharedConfig.legacyRigKey)
        try secrets.write(SharedConfig.tokenKey, "tok")
        XCTAssertEqual(config.pairing, PairingPayload(origin: URL(string: "https://a.dev")!, phoneId: nil, token: "tok"))
        try config.save(PairingPayload.parse("https://a.dev/pair#p=ph_1&t=tok2"))
        XCTAssertNil(defaults.string(forKey: SharedConfig.legacyRigKey))
    }

    func testRemovedFlagClearsOnANewLink() throws {
        let (config, _, _) = makeConfig()
        try config.save(PairingPayload.parse("https://a.dev/pair#p=ph_1&t=tok"))
        config.removed = true
        XCTAssertTrue(config.removed)
        XCTAssertNotNil(config.pairing, "the link stays so the app can say what happened")
        try config.save(PairingPayload.parse("https://a.dev/pair#p=ph_2&t=tok2"))
        XCTAssertFalse(config.removed)
    }

    func testClearRemovesEverything() throws {
        let (config, secrets, defaults) = makeConfig()
        try config.save(PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fa.dev&p=ph_1&t=tok"))
        config.removed = true
        try config.clear()
        XCTAssertNil(config.pairing)
        XCTAssertNil(secrets.read(SharedConfig.tokenKey))
        XCTAssertNil(defaults.string(forKey: SharedConfig.phoneKey))
        XCTAssertFalse(config.removed)
    }

    func testMissingTokenMeansUnlinked() throws {
        let (config, secrets, _) = makeConfig()
        try config.save(PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fa.dev&p=ph_1&t=tok"))
        try secrets.write(SharedConfig.tokenKey, nil)
        XCTAssertNil(config.pairing)
    }

    func testNativeScreenIsSharedAndSurvivesUnlink() throws {
        let (config, _, _) = makeConfig()
        XCTAssertNil(config.nativeScreen)
        config.nativeScreen = .init(w: 1206, h: 2622)
        try config.clear()
        XCTAssertEqual(config.nativeScreen, .init(w: 1206, h: 2622))
    }
}
