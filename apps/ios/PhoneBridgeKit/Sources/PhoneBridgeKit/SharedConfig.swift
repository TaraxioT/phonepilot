import Foundation
import Security

/// Where the token lives. The app and the broadcast extension share one Keychain access group.
public protocol SecretStore: Sendable {
    func read(_ key: String) -> String?
    func write(_ key: String, _ value: String?) throws
}

/// Pairing shared by the app and the broadcast extension: origin and rigId in App Group defaults,
/// the phone token in the shared Keychain group.
public final class SharedConfig: @unchecked Sendable {
    public static let appGroup = "group.com.scalexy.espauto.phonebridge"
    static let originKey = "pairing.origin"
    static let rigKey = "pairing.rigId"
    static let tokenKey = "pairing.phoneToken"
    static let screenKey = "device.nativeScreen"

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
              let rig = defaults.string(forKey: Self.rigKey),
              let token = secrets.read(Self.tokenKey) else { return nil }
        return PairingPayload(origin: origin, rigId: rig, token: token)
    }

    public func save(_ p: PairingPayload) throws {
        try secrets.write(Self.tokenKey, p.token)
        defaults.set(p.origin.absoluteString, forKey: Self.originKey)
        defaults.set(p.rigId, forKey: Self.rigKey)
    }

    /// Native screen pixels, written by the app (the extension can't read `UIScreen`, and ReplayKit buffers are downscaled).
    public var nativeScreen: PhoneHello.Screen? {
        get {
            guard let a = defaults.array(forKey: Self.screenKey) as? [Int], a.count == 2 else { return nil }
            return .init(w: a[0], h: a[1])
        }
        set { defaults.set(newValue.map { [$0.w, $0.h] }, forKey: Self.screenKey) }
    }

    public func clear() throws {
        try secrets.write(Self.tokenKey, nil)
        defaults.removeObject(forKey: Self.originKey)
        defaults.removeObject(forKey: Self.rigKey)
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
    public let service = "com.scalexy.espauto.phonebridge"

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
