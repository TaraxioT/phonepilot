import Foundation

// The phone app's HTTP API (contracts/src/setup.ts APP_ROUTES) and the shapes it reads and writes. Decoders read only
// the fields the app uses; anything else in the JSON is ignored, and enum-like strings stay plain strings so a newer
// server never breaks an older app.

// MARK: - RigStatus (contracts/src/api.ts)

/// Status of the hub this phone belongs to: a Clicker with every phone attached to it, or (rigId "phone:<id>",
/// clicker nil) this phone alone. `you` names the calling phone.
public struct RigStatus: Codable, Equatable, Sendable {
    public struct Bridge: Codable, Equatable, Sendable {
        public var online: Bool
        public var fw: String?
        /// "touch" | "abs_mouse" | "rel_mouse"
        public var mode: String?
        public var bleConnected: Bool
        public var lastSeen: Int64?
        public init(online: Bool, fw: String? = nil, mode: String? = nil, bleConnected: Bool, lastSeen: Int64? = nil) {
            self.online = online; self.fw = fw; self.mode = mode; self.bleConnected = bleConnected; self.lastSeen = lastSeen
        }
    }

    public struct Phone: Codable, Equatable, Sendable {
        public var online: Bool
        /// "ios" | "android"
        public var platform: String?
        public var appVer: String?
        public var lastSeen: Int64?
        public init(online: Bool, platform: String? = nil, appVer: String? = nil, lastSeen: Int64? = nil) {
            self.online = online; self.platform = platform; self.appVer = appVer; self.lastSeen = lastSeen
        }
    }

    public struct StepRecord: Codable, Equatable, Sendable {
        public var state: String
        public var detail: String?
        public var at: Int64
        public init(state: String, detail: String? = nil, at: Int64) { self.state = state; self.detail = detail; self.at = at }
    }

    /// One phone of this hub. On a Clicker hub exactly one is active (the phone the Clicker serves).
    public struct HubPhone: Codable, Equatable, Sendable {
        public var id: String
        public var name: String
        public var platform: String
        public var online: Bool
        public var active: Bool
        public var lastSeen: Int64?
        /// Onboarding progress per step (contracts SetupProgress).
        public var setup: [String: StepRecord]?
        /// "pending" (server linked, Bluetooth not finished) | "attached" | nil (no Clicker).
        public var attach: String?
        /// This phone is active and the Clicker is online and connected to it over Bluetooth in its mode.
        public var clickerConnected: Bool?
        /// Unattended (all optional): "on" | "off" | "locked" (absent = unknown, always so for an iPhone); the Clicker
        /// holds this phone's unlock code; the hub knows where this iPhone's Start Broadcast button is.
        public var screen: String?
        public var passcode: Bool?
        public var shareLearned: Bool?

        public init(id: String, name: String, platform: String, online: Bool = true, active: Bool, lastSeen: Int64? = nil,
                    setup: [String: StepRecord]? = nil, attach: String? = nil, clickerConnected: Bool? = nil,
                    screen: String? = nil, passcode: Bool? = nil, shareLearned: Bool? = nil) {
            self.id = id; self.name = name; self.platform = platform; self.online = online; self.active = active
            self.lastSeen = lastSeen; self.setup = setup; self.attach = attach; self.clickerConnected = clickerConnected
            self.screen = screen; self.passcode = passcode; self.shareLearned = shareLearned
        }
    }

    public struct Clicker: Codable, Equatable, Sendable {
        public struct Features: Codable, Equatable, Sendable {
            public var selectPhone: Bool
            public var ui: Bool
            /// In-app iPhone attach with AccessorySetupKit (fw ≥ 0.3.0).
            public var iosAttach: Bool
            public init(selectPhone: Bool, ui: Bool, iosAttach: Bool) { self.selectPhone = selectPhone; self.ui = ui; self.iosAttach = iosAttach }
            public static let none = Features(selectPhone: false, ui: false, iosAttach: false)
        }
        public var id: String
        public var name: String
        public var fw: String?
        public var features: Features
        public init(id: String, name: String, fw: String? = nil, features: Features) {
            self.id = id; self.name = name; self.fw = fw; self.features = features
        }
    }

    /// A bring-up in progress: the Clicker is waking a phone, unlocking it, opening the app or starting the sharing.
    public struct BringUp: Codable, Equatable, Sendable {
        public var phoneId: String
        /// "waking" | "unlocking" | "opening_app" | "starting_share" | "checking"
        public var step: String
        public var startedAt: Int64
        public init(phoneId: String, step: String, startedAt: Int64) { self.phoneId = phoneId; self.step = step; self.startedAt = startedAt }
    }

    public var rigId: String
    public var paused: Bool
    public var activeRunId: String?
    public var bridge: Bridge
    public var phone: Phone
    /// Optional: older hubs omit it.
    public var phones: [HubPhone]?
    /// nil on a phone-only hub (and from older hubs).
    public var clicker: Clicker?
    /// Only on /app/* responses: the calling phone's id.
    public var you: String?
    /// Unattended: a bring-up running on this hub (optional; older hubs omit it).
    public var bringUp: BringUp?

    public init(rigId: String, paused: Bool = false, activeRunId: String? = nil, bridge: Bridge, phone: Phone,
                phones: [HubPhone]? = nil, clicker: Clicker? = nil, you: String? = nil, bringUp: BringUp? = nil) {
        self.rigId = rigId; self.paused = paused; self.activeRunId = activeRunId; self.bridge = bridge; self.phone = phone
        self.phones = phones; self.clicker = clicker; self.you = you; self.bringUp = bringUp
    }

    /// The calling phone's entry.
    public var me: HubPhone? { you.flatMap { id in phones?.first { $0.id == id } } }
    /// The phone the Clicker serves now, when it isn't this one.
    public var servedElsewhere: HubPhone? { phones?.first { $0.active && $0.id != you } }
    /// The computer is bringing this phone up (waking, unlocking, opening PhoneBridge, starting the sharing).
    public var bringingMeUp: Bool { you != nil && bringUp?.phoneId == you }
}

// MARK: - Other /app shapes

/// `GET /app/activity`: what the AI is doing on this phone (its newest task while it runs, or up to 10 min after).
public struct AppActivity: Codable, Equatable, Sendable {
    public struct Run: Codable, Equatable, Sendable {
        public var id: String
        public var prompt: String?
        /// queued | running | waiting_approval | succeeded | failed | cancelled
        public var status: String
        public var step: Int
        public var last: String?
        public var startedAt: Int64
        public var endedAt: Int64?
        public init(id: String, prompt: String?, status: String, step: Int, last: String?, startedAt: Int64, endedAt: Int64?) {
            self.id = id; self.prompt = prompt; self.status = status; self.step = step; self.last = last
            self.startedAt = startedAt; self.endedAt = endedAt
        }
    }
    public var run: Run?
    public init(run: Run?) { self.run = run }
}

public struct AttachClickerRequest: Codable, Equatable, Sendable {
    public var clickerId: String
    public init(clickerId: String) { self.clickerId = clickerId }
}

/// `POST /app/clickers`: a brand-new Clicker's server settings, shown once, for setup `set_server`.
public struct AppNewClickerResponse: Codable, Equatable, Sendable {
    public var clickerId: String
    public var bridgeToken: String
    public var origin: String
    public init(clickerId: String, bridgeToken: String, origin: String) {
        self.clickerId = clickerId; self.bridgeToken = bridgeToken; self.origin = origin
    }
}

/// `POST /app/bridge-token`: a fresh key for this phone's attached Clicker (the old one stops working), for `set_server`.
public struct AppBridgeTokenResponse: Codable, Equatable, Sendable {
    public var bridgeToken: String
    public init(bridgeToken: String) { self.bridgeToken = bridgeToken }
}

public struct AppTestTapRequest: Codable, Equatable, Sendable {
    public var x: Double, y: Double
    public init(x: Double, y: Double) { self.x = x; self.y = y }
}

/// The Clicker's answer to a command (contracts/src/device.ts DeviceAck).
public struct DeviceAck: Codable, Equatable, Sendable {
    public var id: String
    public var ok: Bool
    public var err: String?
    public var durMs: Int
    public init(id: String, ok: Bool, err: String? = nil, durMs: Int) { self.id = id; self.ok = ok; self.err = err; self.durMs = durMs }
}

// MARK: - Errors

/// An error from the /app API. `code` is the ApiError code, or "http_<status>" / "network" / "bad_response".
public struct AppApiError: Error, Equatable, Sendable {
    public var code: String
    public var status: Int?
    public var detail: String?

    public init(code: String, status: Int? = nil, detail: String? = nil) {
        self.code = code; self.status = status; self.detail = detail
    }

    /// The server no longer knows this phone's token: it was removed from the account.
    public var isRemoved: Bool { code == "unauthorized" || status == 401 }
    public var isNetwork: Bool { code == "network" }

    public static let removedMessage = "This phone was removed. Scan a new code to link it again."

    /// One line for the person holding the phone: what happened and what to do.
    public var message: String {
        if isRemoved { return Self.removedMessage }
        switch code {
        case "network": return "Can't reach Phonepilot. Check this iPhone's internet connection."
        case "busy": return "A task is using this Phonepilot Keyboard. Stop it or wait for it to finish."
        case "bridge_offline": return "The Phonepilot Keyboard is offline. Check that it is plugged in and on Wi-Fi, then try again."
        case "paused": return "Tasks are paused on the computer. Resume them there, then try again."
        case "timeout": return "The Phonepilot Keyboard didn't answer in time. Try again."
        case "bad_response": return "Phonepilot sent something this app can't read. Update the Phonepilot app."
        // Both carry a sentence written for people ("Attach a Clicker…", "Update the Clicker to 0.3.0…").
        case "needs_clicker", "conflict":
            return Self.plain(detail) ?? "Attach a Phonepilot Keyboard so the AI can work on this phone."
        case "not_found":
            // An unknown route answers not_found with "METHOD /path": an older server.
            if let d = detail, d.hasPrefix("GET /") || d.hasPrefix("POST /") { return "Phonepilot needs an update to do this." }
            return "That Phonepilot Keyboard isn't in your account."
        default:
            return Self.plain(detail) ?? "Something went wrong. Try again."
        }
    }

    /// A server detail that reads as a sentence (capitalised, no code words), else nil.
    static func plain(_ detail: String?) -> String? {
        guard let d = detail?.trimmingCharacters(in: .whitespaces), let first = d.first, first.isUppercase else { return nil }
        return d
    }
}

// MARK: - Client

/// The /app API, authenticated with the phone's token only: `Authorization: Bearer <token>`.
public struct AppApiClient: Sendable {
    public enum Route: String, Sendable, CaseIterable {
        case status = "GET /app/status"
        case setupProgress = "POST /app/setup-progress"
        case attach = "POST /app/attach"
        case newClicker = "POST /app/clickers"
        case bridgeToken = "POST /app/bridge-token"
        case useClicker = "POST /app/use-clicker"
        case detach = "POST /app/detach"
        case testTap = "POST /app/test-tap"
        case activity = "GET /app/activity"
        case sharePrompt = "POST /app/share-prompt"

        public var method: String { String(rawValue.split(separator: " ")[0]) }
        public var path: String { String(rawValue.split(separator: " ")[1]) }
    }

    public let origin: URL
    public let token: String
    let session: URLSession

    /// One session for every client: the app makes a client per poll (every 2–3 s), and a session per client would open
    /// a new connection (and TLS handshake) each time and is never invalidated.
    public static let defaultSession = URLSession(configuration: .ephemeral)

    public init(origin: URL, token: String, session: URLSession = AppApiClient.defaultSession) {
        self.origin = origin
        self.token = token
        self.session = session
    }

    public init(pairing: PairingPayload, session: URLSession = AppApiClient.defaultSession) {
        self.init(origin: pairing.origin, token: pairing.token, session: session)
    }

    /// The request for `route`; POSTs carry `body` as JSON (`{}` when nil).
    public func request(_ route: Route, body: Data? = nil) -> URLRequest {
        var r = URLRequest(url: origin.appending(path: route.path), timeoutInterval: 15)
        r.httpMethod = route.method
        r.cachePolicy = .reloadIgnoringLocalCacheData
        r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        r.setValue("application/json", forHTTPHeaderField: "Accept")
        if route.method == "POST" {
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = body ?? Data("{}".utf8)
        }
        return r
    }

    public static func encode<T: Encodable>(_ value: T) -> Data {
        let e = JSONEncoder()
        e.outputFormatting = .sortedKeys
        return (try? e.encode(value)) ?? Data("{}".utf8)
    }

    public func status() async throws(AppApiError) -> RigStatus { try await call(.status) }
    public func activity() async throws(AppApiError) -> AppActivity { try await call(.activity) }

    /// Where screen sharing stands on this iPhone (shown: iOS's Start Broadcast sheet is up; stopped: sharing ended while
    /// the app was in front) → 204.
    public func sharePrompt(_ state: SharePromptRequest.State) async throws(AppApiError) {
        _ = try await send(.sharePrompt, body: Self.encode(SharePromptRequest(state)))
    }

    /// Reports one onboarding step → 204.
    public func setupProgress(_ report: SetupReport) async throws(AppApiError) {
        _ = try await send(.setupProgress, body: Self.encode(report))
    }

    /// Attaches a Clicker of this account to this phone and makes this phone the one it serves.
    public func attach(clickerId: String) async throws(AppApiError) -> RigStatus {
        try await call(.attach, body: Self.encode(AttachClickerRequest(clickerId: clickerId)))
    }

    /// A brand-new Clicker: created, attached to this phone, its server settings returned once.
    public func newClicker() async throws(AppApiError) -> AppNewClickerResponse { try await call(.newClicker) }

    /// A fresh key for this phone's attached Clicker (the old one stops working). needs_clicker without one.
    public func bridgeToken() async throws(AppApiError) -> AppBridgeTokenResponse { try await call(.bridgeToken) }

    /// The origin a Clicker is given in `set_server` for this Phonepilot server: the link's origin, without a trailing slash.
    public var setupOrigin: String {
        let s = origin.absoluteString
        return s.hasSuffix("/") ? String(s.dropLast()) : s
    }

    /// "Use it here": this phone's Clicker serves this phone now.
    public func useClicker() async throws(AppApiError) -> RigStatus { try await call(.useClicker) }

    /// Detaches this phone's Clicker (server side only).
    public func detach() async throws(AppApiError) -> RigStatus { try await call(.detach) }

    /// One tap through the Clicker at normalised screen coordinates.
    public func testTap(x: Double, y: Double) async throws(AppApiError) -> DeviceAck {
        try await call(.testTap, body: Self.encode(AppTestTapRequest(x: x, y: y)))
    }

    private func call<T: Decodable>(_ route: Route, body: Data? = nil) async throws(AppApiError) -> T {
        let (data, status) = try await send(route, body: body)
        return try Self.decode(T.self, data, status: status)
    }

    private func send(_ route: Route, body: Data?) async throws(AppApiError) -> (Data, Int) {
        let data: Data, response: URLResponse
        do { (data, response) = try await session.data(for: request(route, body: body)) } catch {
            throw AppApiError(code: "network", detail: error.localizedDescription)
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else { throw Self.error(data, status: status) }
        return (data, status)
    }

    /// An ApiError body `{ error, detail? }`, or "http_<status>".
    public static func error(_ data: Data, status: Int) -> AppApiError {
        struct ApiError: Decodable { let error: String; let detail: String? }
        let e = try? JSONDecoder().decode(ApiError.self, from: data)
        return AppApiError(code: e?.error ?? "http_\(status)", status: status, detail: e?.detail)
    }

    /// Decodes a 2xx body as `T`, anything else as an ApiError.
    public static func decode<T: Decodable>(_ type: T.Type, _ data: Data, status: Int) throws(AppApiError) -> T {
        guard (200..<300).contains(status) else { throw error(data, status: status) }
        do { return try JSONDecoder().decode(T.self, from: data) } catch {
            throw AppApiError(code: "bad_response", status: status, detail: "\(T.self)")
        }
    }

    /// RigStatus convenience (tests and fixtures).
    public static func decode(_ data: Data, status: Int) throws(AppApiError) -> RigStatus {
        try decode(RigStatus.self, data, status: status)
    }
}
