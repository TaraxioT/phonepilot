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

/// The phone's socket to its rig's DeviceHub: `wss://…/ws/phone?rig=…` with a Bearer token.
/// Sends `hello` on connect, a `"ping"` every 20 s, answers each message through `handler` one at a time,
/// and reconnects with backoff.
public final class HubClient: @unchecked Sendable {
    public enum State: Equatable, Sendable { case connecting, connected, waiting(retryIn: Double, reason: String), stopped }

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
        while !Task.isCancelled {
            onState?(.connecting)
            var req = URLRequest(url: url)
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            let task = session.webSocketTask(with: req)
            task.maximumMessageSize = 4 * 1024 * 1024
            task.resume()
            let reason = await serve(task) { backoff.reset() }
            task.cancel(with: .goingAway, reason: nil)
            if Task.isCancelled { break }
            let delay = backoff.next()
            onState?(.waiting(retryIn: Double(delay.components.seconds), reason: reason))
            try? await Task.sleep(for: delay)
        }
    }

    /// Runs one connection until it fails; returns why.
    private func serve(_ task: URLSessionWebSocketTask, onAlive: () -> Void) async -> String {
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
            return "cancelled"
        } catch {
            return task.closeCode != .invalid ? "closed \(task.closeCode.rawValue)" : error.localizedDescription
        }
    }
}
