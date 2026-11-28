import Foundation
import Network
import Synchronization

/// Minimal local WebSocket server (Network.framework) standing in for the DeviceHub.
final class TestHub: @unchecked Sendable {
    final class Conn: @unchecked Sendable {
        let nw: NWConnection
        var authorization: String?
        init(_ nw: NWConnection) { self.nw = nw }

        func receive(timeout: Double) async throws -> String {
            try await withTimeout(timeout) {
                try await withCheckedThrowingContinuation { (c: CheckedContinuation<String, Error>) in
                    self.nw.receiveMessage { data, _, _, error in
                        if let error { return c.resume(throwing: error) }
                        c.resume(returning: String(data: data ?? Data(), encoding: .utf8) ?? "")
                    }
                }
            }
        }

        func send(_ text: String) async throws {
            let meta = NWProtocolWebSocket.Metadata(opcode: .text)
            let ctx = NWConnection.ContentContext(identifier: "t", metadata: [meta])
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                nw.send(content: Data(text.utf8), contentContext: ctx, isComplete: true, completion: .contentProcessed { e in
                    if let e { c.resume(throwing: e) } else { c.resume() }
                })
            }
        }

        func close() { nw.cancel() }

        /// Sends a WebSocket close frame with `code`, then drops the connection.
        func close(code: Int) async throws {
            let meta = NWProtocolWebSocket.Metadata(opcode: .close)
            meta.closeCode = .privateCode(UInt16(code))
            let ctx = NWConnection.ContentContext(identifier: "close", metadata: [meta])
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                nw.send(content: nil, contentContext: ctx, isComplete: true, completion: .contentProcessed { e in
                    if let e { c.resume(throwing: e) } else { c.resume() }
                })
            }
            try? await Task.sleep(for: .milliseconds(100))
            nw.cancel()
        }
    }

    private let listener: NWListener
    private let queue = DispatchQueue(label: "testhub")
    private var pending: [Conn] = []
    private var waiters: [CheckedContinuation<Conn, Never>] = []
    private let lock = NSLock()

    init() throws {
        let ws = NWProtocolWebSocket.Options()
        ws.autoReplyPing = true
        // Capture the upgrade request per connection.
        ws.setClientRequestHandler(queue) { _, headers in
            TestHub.lastAuth.withLock { $0 = headers.first { $0.name.lowercased() == "authorization" }?.value }
            return NWProtocolWebSocket.Response(status: .accept, subprotocol: nil)
        }
        let params = NWParameters.tcp
        params.defaultProtocolStack.applicationProtocols.insert(ws, at: 0)
        listener = try NWListener(using: params, on: .any)
        let ready = DispatchSemaphore(value: 0)
        listener.stateUpdateHandler = { if case .ready = $0 { ready.signal() } }
        listener.newConnectionHandler = { [weak self] nw in self?.accept(nw) }
        listener.start(queue: queue)
        _ = ready.wait(timeout: .now() + 5)
    }

    static let lastAuth = Mutex<String?>(nil)

    func url(path: String) -> URL { URL(string: "ws://127.0.0.1:\(listener.port!.rawValue)\(path)")! }

    /// Connections accepted so far (ready or not).
    var accepted: Int { lock.withLock { acceptedCount } }
    private var acceptedCount = 0

    private func accept(_ nw: NWConnection) {
        lock.withLock { acceptedCount += 1 }
        let conn = Conn(nw)
        nw.stateUpdateHandler = { [weak self] state in
            guard case .ready = state, let self else { return }
            conn.authorization = TestHub.lastAuth.withLock { $0 }
            self.lock.withLock {
                if self.waiters.isEmpty { self.pending.append(conn) } else { self.waiters.removeFirst().resume(returning: conn) }
            }
        }
        nw.start(queue: queue)
    }

    func nextConnection(timeout: Double) async throws -> Conn {
        try await withTimeout(timeout) {
            await withCheckedContinuation { (c: CheckedContinuation<Conn, Never>) in
                self.lock.withLock {
                    if self.pending.isEmpty { self.waiters.append(c) } else { c.resume(returning: self.pending.removeFirst()) }
                }
            }
        }
    }

    func stop() { listener.cancel() }
}

struct TimeoutError: Error {}

func withTimeout<T: Sendable>(_ seconds: Double, _ op: @escaping @Sendable () async throws -> T) async throws -> T {
    try await withThrowingTaskGroup(of: T.self) { g in
        g.addTask { try await op() }
        g.addTask { try await Task.sleep(for: .seconds(seconds)); throw TimeoutError() }
        let r = try await g.next()!
        g.cancelAll()
        return r
    }
}

/// Plain-TCP server that answers every request with one raw HTTP response and closes: stands in for the Worker refusing
/// a WebSocket upgrade (a removed phone's token gets `401 unauthorized` before any socket exists).
final class RawHTTPServer: @unchecked Sendable {
    private let listener: NWListener
    private let queue = DispatchQueue(label: "rawhttp")
    private let lock = NSLock()
    private var count = 0

    init(status: Int, reason: String, body: String) throws {
        let response = "HTTP/1.1 \(status) \(reason)\r\nContent-Type: application/json\r\nContent-Length: \(body.utf8.count)\r\n"
            + "Connection: close\r\n\r\n\(body)"
        listener = try NWListener(using: .tcp, on: .any)
        let ready = DispatchSemaphore(value: 0)
        listener.stateUpdateHandler = { if case .ready = $0 { ready.signal() } }
        listener.newConnectionHandler = { [weak self] nw in
            self?.lock.withLock { self?.count += 1 }
            nw.start(queue: self?.queue ?? .main)
            // Read the request head, then answer and close.
            nw.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { _, _, _, _ in
                nw.send(content: Data(response.utf8), completion: .contentProcessed { _ in nw.cancel() })
            }
        }
        listener.start(queue: queue)
        _ = ready.wait(timeout: .now() + 5)
    }

    /// Requests received so far.
    var requests: Int { lock.withLock { count } }

    func url(path: String) -> URL { URL(string: "ws://127.0.0.1:\(listener.port!.rawValue)\(path)")! }

    func stop() { listener.cancel() }
}
