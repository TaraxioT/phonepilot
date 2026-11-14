import Foundation

/// `RigStatus` from `GET /app/status` and `POST /app/use-board` (contracts/src/api.ts). Only the fields the app reads;
/// anything else in the JSON is ignored, and unknown enum values decode as plain strings.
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
        public var lastSeen: Int64?
        public init(online: Bool, platform: String? = nil, lastSeen: Int64? = nil) {
            self.online = online; self.platform = platform; self.lastSeen = lastSeen
        }
    }

    /// One phone paired to the rig's board; exactly one is active.
    public struct RigPhone: Codable, Equatable, Sendable {
        public var id: String
        public var name: String
        public var platform: String
        public var online: Bool
        public var active: Bool
        public init(id: String, name: String, platform: String, online: Bool = true, active: Bool) {
            self.id = id; self.name = name; self.platform = platform; self.online = online; self.active = active
        }
    }

    public var rigId: String
    public var paused: Bool
    public var activeRunId: String?
    public var bridge: Bridge
    public var phone: Phone
    /// Optional: older hubs omit it.
    public var phones: [RigPhone]?
    /// Only on /app/* responses: the calling phone's id.
    public var you: String?

    public init(rigId: String, paused: Bool = false, activeRunId: String? = nil, bridge: Bridge, phone: Phone,
                phones: [RigPhone]? = nil, you: String? = nil) {
        self.rigId = rigId; self.paused = paused; self.activeRunId = activeRunId; self.bridge = bridge; self.phone = phone
        self.phones = phones; self.you = you
    }
}

/// What the app shows about the board, derived from one `RigStatus` (the rule in contracts/src/setup.ts `useBoard`):
/// "the board is connected to this phone" = phones[active].id == you && bridge.online && bridge.bleConnected &&
/// bridge.mode == "abs_mouse". iOS hides HID devices from apps, so this is how the app knows, not Bluetooth.
public struct BoardLink: Equatable, Sendable {
    /// This iPhone is the rig's active phone (the board runs in its mode).
    public var holdsBoard: Bool
    /// The board is online and connected to this iPhone over Bluetooth as a mouse.
    public var connected: Bool
    /// The active phone's name when it isn't this one.
    public var otherPhoneName: String?
    /// A task is running on the board: switching is refused until it ends.
    public var busy: Bool
    /// The board is reachable by the server at all.
    public var boardOnline: Bool

    public init(holdsBoard: Bool, connected: Bool, otherPhoneName: String?, busy: Bool, boardOnline: Bool) {
        self.holdsBoard = holdsBoard; self.connected = connected; self.otherPhoneName = otherPhoneName
        self.busy = busy; self.boardOnline = boardOnline
    }

    public static let mouseMode = "abs_mouse"

    public init(_ s: RigStatus) {
        let active = s.phones?.first { $0.active }
        let holds: Bool
        if let active {
            // `you` names this phone. A hub that doesn't send it yet: the rig's only iPhone is this one.
            let me = s.you ?? s.phones.flatMap { ps in
                let iphones = ps.filter { $0.platform == "ios" }
                return iphones.count == 1 ? iphones[0].id : nil
            }
            holds = me.map { $0 == active.id } ?? (active.platform == "ios")
        } else {
            // Older hub without `phones`: one phone per rig, so the rig's phone is this one.
            holds = true
        }
        self.init(holdsBoard: holds,
                  connected: holds && s.bridge.online && s.bridge.bleConnected && s.bridge.mode == Self.mouseMode,
                  otherPhoneName: holds ? nil : active?.name,
                  busy: s.activeRunId != nil,
                  boardOnline: s.bridge.online)
    }
}

/// An error from the /app API. `code` is the ApiError code, or "http_<status>" / "network" / "bad_response".
public struct AppApiError: Error, Equatable, Sendable {
    public var code: String
    public var status: Int?
    public var detail: String?

    public init(code: String, status: Int? = nil, detail: String? = nil) {
        self.code = code; self.status = status; self.detail = detail
    }

    /// `POST /app/use-board` answers 409 busy while a task runs (elsewhere busy is 429).
    public var isBusy: Bool { code == "busy" || status == 409 }

    /// One line for the user.
    public var message: String {
        if status == 401 || status == 403 { return "The server didn't accept this phone. Scan the pairing QR code again." }
        if isBusy { return "A task is running on the board. Try when it ends." }
        switch code {
        case "network": return "Can't reach the server. Check the phone's internet connection."
        case "bridge_offline": return "The board isn't connected to the server."
        case "paused": return "This rig is paused on the website."
        default:
            if status == 404 { return "The server doesn't support this yet (it needs the latest cloud update)." }
            return detail ?? "Server error (\(code))."
        }
    }
}

/// The phone app's HTTP API (contracts/src/setup.ts APP_ROUTES), authenticated with the stored pairing:
/// `Authorization: Bearer <phoneToken>`, `X-Rig-Id: <rigId>`.
public struct AppApiClient: Sendable {
    public enum Route: String, Sendable {
        case status = "GET /app/status"
        case useBoard = "POST /app/use-board"

        var method: String { String(rawValue.split(separator: " ")[0]) }
        var path: String { String(rawValue.split(separator: " ")[1]) }
    }

    public static let rigHeader = "X-Rig-Id"

    public let pairing: PairingPayload
    private let session: URLSession

    public init(pairing: PairingPayload, session: URLSession = URLSession(configuration: .ephemeral)) {
        self.pairing = pairing
        self.session = session
    }

    public func request(_ route: Route) -> URLRequest {
        var r = URLRequest(url: pairing.origin.appending(path: route.path), timeoutInterval: 15)
        r.httpMethod = route.method
        r.cachePolicy = .reloadIgnoringLocalCacheData
        r.setValue("Bearer \(pairing.token)", forHTTPHeaderField: "Authorization")
        r.setValue(pairing.rigId, forHTTPHeaderField: Self.rigHeader)
        r.setValue("application/json", forHTTPHeaderField: "Accept")
        if route.method == "POST" {
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = Data("{}".utf8)
        }
        return r
    }

    public func status() async throws(AppApiError) -> RigStatus { try await call(.status) }

    /// Makes this phone the board's active phone; the board restarts as a mouse. Throws `isBusy` during a run.
    public func useBoard() async throws(AppApiError) -> RigStatus { try await call(.useBoard) }

    private func call(_ route: Route) async throws(AppApiError) -> RigStatus {
        let data: Data, response: URLResponse
        do { (data, response) = try await session.data(for: request(route)) } catch {
            throw AppApiError(code: "network", detail: error.localizedDescription)
        }
        return try Self.decode(data, status: (response as? HTTPURLResponse)?.statusCode ?? 0)
    }

    /// Decodes a 2xx body as RigStatus, anything else as an ApiError `{ error, detail? }`.
    public static func decode(_ data: Data, status: Int) throws(AppApiError) -> RigStatus {
        guard (200..<300).contains(status) else {
            struct ApiError: Decodable { let error: String; let detail: String? }
            let e = try? JSONDecoder().decode(ApiError.self, from: data)
            throw AppApiError(code: e?.error ?? "http_\(status)", status: status, detail: e?.detail)
        }
        do { return try JSONDecoder().decode(RigStatus.self, from: data) } catch {
            throw AppApiError(code: "bad_response", status: status, detail: "The server sent a status this app can't read.")
        }
    }
}
