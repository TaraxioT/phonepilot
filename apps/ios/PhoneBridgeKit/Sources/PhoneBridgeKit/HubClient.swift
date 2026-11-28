import Foundation

/// Reconnect delay: 1 s doubling to 30 s; reset once the hub talks to us.
public struct Backoff: Sendable {
    public let initial: Duration, maximum: Duration
    private var current: Duration?
    public init(initial: Duration = .seconds(1), maximum: Duration = .seconds(30)) { self.initial = initial; self.maximum = maximum }
    public mutating func next() -> Duration {
        let d = current.map { min($0 * 2, maximum) } ?? initial
        current = d
        return d
    }
    public mutating func reset() { current = nil }
}

/// Close codes the server's hub uses (contracts/src/setup.ts HUB_CLOSE).
public enum HubClose {
    public static let replaced = 4000, tokenRotated = 4001, noReply = 4002, idle = 4003
    /// This phone was deleted: its token is dead. Stop; the app asks for a new code.
    public static let removed = 4004
    /// This phone moved to another hub (attached, detached, its Clicker changed): reconnect at once, same token.
    public static let moved = 4005

    public enum Action: Equatable, Sendable { case reconnectNow, backoff, stop }

    /// What to do after the socket closed with `code` (nil when it failed without a close frame).
    public static func action(forClose code: Int?) -> Action {
        switch code {
        case moved: .reconnectNow
        case removed: .stop
        default: .backoff
        }
    }

    /// At most this many immediate reconnects in a row (a hub that keeps answering 4005 falls back to backoff).
    public static let maxImmediate = 3
}

/// The phone's socket to the server: `wss://…/ws/phone` with only a Bearer token; the server routes it to the hub the
/// phone belongs to now. Sends `hello` on connect, a `"ping"` every 20 s, answers each message through `handler` one at
/// a time, reconnects with backoff, at once after 4005 (moved), and stops for good after 4004 (removed) or when the
/// server refuses the upgrade with 401 (a removed phone's token, on any later connect).
public final class HubClient: @unchecked Sendable {
    public enum State: Equatable, Sendable {
        case connecting, connected, waiting(retryIn: Double, reason: String), stopped
        /// Closed with 4004, or the upgrade refused with 401: this phone was removed from the account.
        case removed
    }

    public typealias Handler = @Sendable (Incoming) async -> Outgoing?

    private let url: URL
    private let token: String
    private let hello: PhoneHello
    private let handler: Handler
    private let session: URLSession
    private let pingEvery: Duration
    public var onState: (@Sendable (State) -> Void)?
    private var loop: Task<Void, Never>?

    public init(url: URL, token: String, hello: PhoneHello, pingEvery: Duration = .seconds(20),
                session: URLSession = URLSession(configuration: .ephemeral), handler: @escaping Handler) {
        self.url = url; self.token = token; self.hello = hello; self.pingEvery = pingEvery
        self.session = session; self.handler = handler
    }

    public convenience init(pairing: PairingPayload, hello: PhoneHello, handler: @escaping Handler) {
        self.init(url: pairing.phoneSocketURL, token: pairing.token, hello: hello, handler: handler)
    }

    public func start() {
        guard loop == nil else { return }
        loop = Task { [weak self] in await self?.run() }
    }

    public func stop() {
        loop?.cancel()
        loop = nil
        onState?(.stopped)
    }

    private func run() async {
        var backoff = Backoff()
        var immediate = 0
        while !Task.isCancelled {
            onState?(.connecting)
            var req = URLRequest(url: url)
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            let task = session.webSocketTask(with: req)
            task.maximumMessageSize = 4 * 1024 * 1024
            task.resume()
            let (reason, code) = await serve(task) { backoff.reset() }
            task.cancel(with: .goingAway, reason: nil)
            if Task.isCancelled { break }
            switch HubClose.action(forClose: code) {
            case .stop:
                onState?(.removed)
                return
            case .reconnectNow where immediate < HubClose.maxImmediate:
                immediate += 1
                backoff.reset()
                continue
            case .reconnectNow, .backoff:
                immediate = 0
                let delay = backoff.next()
                onState?(.waiting(retryIn: Double(delay.components.seconds), reason: reason))
                try? await Task.sleep(for: delay)
            }
        }
    }

    /// Runs one connection until it fails; returns why, and the close code when the server sent one.
    private func serve(_ task: URLSessionWebSocketTask, onAlive: () -> Void) async -> (String, Int?) {
        do {
            try await task.send(.string(String(decoding: JSONEncoder().encode(hello), as: UTF8.self)))
            onState?(.connected)
            let pinger = Task { [pingEvery] in
                while !Task.isCancelled {
                    try? await Task.sleep(for: pingEvery)
                    if Task.isCancelled { break }
                    try? await task.send(.string("ping"))
                }
            }
            defer { pinger.cancel() }
            while !Task.isCancelled {
                let msg = try await task.receive()
                onAlive()
                guard case .string(let text) = msg else { continue }
                if let out = await handler(Incoming.decode(text)) {
                    try await task.send(.string(try out.text()))
                }
            }
            return ("cancelled", nil)
        } catch {
            let code = task.closeCode.rawValue
            if code != URLSessionWebSocketTask.CloseCode.invalid.rawValue { return ("closed \(code)", code) }
            // No socket: the server refused the upgrade. 401 = this phone's token is dead, the same as a 4004 close.
            if (task.response as? HTTPURLResponse)?.statusCode == 401 { return ("refused 401", HubClose.removed) }
            return (error.localizedDescription, nil)
        }
    }
}
