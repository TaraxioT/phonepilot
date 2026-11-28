import Foundation
import Security

/// Where the token lives. The app and the broadcast extension share one Keychain access group.
public protocol SecretStore: Sendable {
    func read(_ key: String) -> String?
    func write(_ key: String, _ value: String?) throws
}

/// The phone link shared by the app and the broadcast extension: origin and phone id in App Group defaults, the phone
/// token in the shared Keychain group.
public final class SharedConfig: @unchecked Sendable {
    /// The App Group (and shared Keychain access group): Info.plist `PPAppGroup` = `$(PP_APP_GROUP)`
    /// (apps/ios/Config/Phonepilot.xcconfig, overridden by Local.xcconfig). Unit tests have no such key and get the
    /// example group.
    public static let appGroup = infoString("PPAppGroup") ?? "group.dev.phonepilot.example.phonebridge"
    /// The App Group without its `group.` prefix (`<bundle prefix>.phonebridge`): the Keychain service and log subsystem.
    public static let appIdentifier = appGroup.hasPrefix("group.") ? String(appGroup.dropFirst("group.".count)) : appGroup

    /// A non-empty, substituted string from the running bundle's Info.plist; nil otherwise.
    public static func infoString(_ key: String, bundle: Bundle = .main) -> String? {
        guard let value = (bundle.object(forInfoDictionaryKey: key) as? String)?.trimmingCharacters(in: .whitespaces),
              !value.isEmpty, !value.contains("$(") else { return nil }
        return value
    }
    static let originKey = "pairing.origin"
    static let phoneKey = "pairing.phoneId"
    /// Written by links made before phones first; read never, removed on the next save or clear.
    static let legacyRigKey = "pairing.rigId"
    /// Set by the broadcast extension when the server closed its socket with 4004 (this phone was removed).
    static let removedKey = "pairing.removed"
    static let tokenKey = "pairing.phoneToken"
    static let screenKey = "device.nativeScreen"
    /// "Start sharing when PhoneBridge opens" (absent = on).
    static let autoShareKey = "share.auto"
    /// Screen sharing has connected at least once on this iPhone (written by the extension and the app).
    static let sharedOnceKey = "share.connectedOnce"

    public let defaults: UserDefaults
    private let secrets: SecretStore

    public init(defaults: UserDefaults, secrets: SecretStore) {
        self.defaults = defaults
        self.secrets = secrets
    }

    /// The App Group configuration used on device.
    public static func shared() -> SharedConfig {
        SharedConfig(defaults: UserDefaults(suiteName: appGroup) ?? .standard,
                     secrets: KeychainStore(accessGroup: appGroup))
    }

    public var pairing: PairingPayload? {
        guard let o = defaults.string(forKey: Self.originKey), let origin = URL(string: o),
              let token = secrets.read(Self.tokenKey) else { return nil }
        return PairingPayload(origin: origin, phoneId: defaults.string(forKey: Self.phoneKey), token: token)
    }

    public func save(_ p: PairingPayload) throws {
        try secrets.write(Self.tokenKey, p.token)
        defaults.set(p.origin.absoluteString, forKey: Self.originKey)
        defaults.set(p.phoneId, forKey: Self.phoneKey)
        defaults.removeObject(forKey: Self.legacyRigKey)
        defaults.removeObject(forKey: Self.removedKey)
    }

    /// Learned from `/app/status.you` when the link was an older `r=` link without the phone's id.
    public func savePhoneId(_ id: String) {
        defaults.set(id, forKey: Self.phoneKey)
    }

    /// The server said this phone is gone (socket closed with 4004, or `/app/*` refused the token). The link stays
    /// stored, so the app can say what happened until a new code replaces it.
    public var removed: Bool {
        get { defaults.bool(forKey: Self.removedKey) }
        set { defaults.set(newValue, forKey: Self.removedKey) }
    }

    /// Native screen pixels, written by the app (the extension can't read `UIScreen`, and ReplayKit buffers are downscaled).
    public var nativeScreen: PhoneHello.Screen? {
        get {
            guard let a = defaults.array(forKey: Self.screenKey) as? [Int], a.count == 2 else { return nil }
            return .init(w: a[0], h: a[1])
        }
        set { defaults.set(newValue.map { [$0.w, $0.h] }, forKey: Self.screenKey) }
    }

    /// "Start sharing when PhoneBridge opens": on coming to the front while sharing is off, the app brings up iOS's
    /// Start Broadcast sheet by itself (`SharePrompter`). On unless the person turned it off.
    public var autoShare: Bool {
        get { defaults.object(forKey: Self.autoShareKey) as? Bool ?? true }
        set { defaults.set(newValue, forKey: Self.autoShareKey) }
    }

    /// Screen sharing has reached Phonepilot at least once on this iPhone, so the person has seen iOS's sheet before.
    public var sharedOnce: Bool {
        get { defaults.bool(forKey: Self.sharedOnceKey) }
        set { defaults.set(newValue, forKey: Self.sharedOnceKey) }
    }

    public func clear() throws {
        try secrets.write(Self.tokenKey, nil)
        defaults.removeObject(forKey: Self.originKey)
        defaults.removeObject(forKey: Self.phoneKey)
        defaults.removeObject(forKey: Self.legacyRigKey)
        defaults.removeObject(forKey: Self.removedKey)
    }
}

/// In-memory store for tests and previews.
public final class MemorySecretStore: SecretStore, @unchecked Sendable {
    private var values: [String: String] = [:]
    private let lock = NSLock()
    public init() {}
    public func read(_ key: String) -> String? { lock.withLock { values[key] } }
    public func write(_ key: String, _ value: String?) throws { lock.withLock { values[key] = value } }
}

/// Generic-password items in a shared access group (an App Group id is a valid Keychain access group on iOS).
public struct KeychainStore: SecretStore {
    public let accessGroup: String
    public let service = SharedConfig.appIdentifier

    public init(accessGroup: String) { self.accessGroup = accessGroup }

    private func query(_ key: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: key,
         kSecAttrAccessGroup as String: accessGroup]
    }

    public func read(_ key: String) -> String? {
        var q = query(key)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    public func write(_ key: String, _ value: String?) throws {
        SecItemDelete(query(key) as CFDictionary)
        guard let value else { return }
        var q = query(key)
        q[kSecValueData as String] = Data(value.utf8)
        // The extension must read the token while the phone is locked after first unlock.
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(q as CFDictionary, nil)
        guard status == errSecSuccess else { throw KeychainError(status: status) }
    }
}

public struct KeychainError: Error, Equatable { public let status: OSStatus }
