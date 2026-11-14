import Foundation

// Onboarding progress, phone → server → computer (contracts/src/setup.ts SetupStep, SetupProgressRequest). The
// computer's Add phone sheet ticks each step live from these reports.

public enum SetupStep: String, Codable, CaseIterable, Sendable {
    case linked, screen, permissions
    case clickerFound = "clicker_found"
    case clickerConnected = "clicker_connected"
    case clickerWifi = "clicker_wifi"
    case clickerOnline = "clicker_online"
    case testTap = "test_tap"
    case ready
}

public enum SetupStepState: String, Codable, Sendable { case active, done, failed, skipped }

/// `POST /app/setup-progress` body.
public struct SetupReport: Codable, Equatable, Sendable {
    public var step: SetupStep
    public var state: SetupStepState
    public var detail: String?

    public static let maxDetail = 200

    public init(_ step: SetupStep, _ state: SetupStepState, detail: String? = nil) {
        self.step = step
        self.state = state
        self.detail = detail.map { String($0.prefix(Self.maxDetail)) }
    }
}

/// Sends setup reports one at a time, in order. A report equal to the last one sent for its step is dropped; a newer
/// report for a step whose older report hasn't gone out yet replaces it. Network failures retry a few times; a removed
/// phone stops reporting.
public actor SetupProgressReporter {
    public typealias Send = @Sendable (SetupReport) async throws(AppApiError) -> Void

    private let send: Send
    private let retryDelay: Duration
    private let maxAttempts: Int
    private var lastSent: [SetupStep: SetupReport] = [:]
    private var queue: [SetupReport] = []
    private var inFlight = false
    private var drain: Task<Void, Never>?
    /// Every report that reached the server, in order.
    public private(set) var delivered: [SetupReport] = []
    /// Set once the server refused the token (phone removed).
    public private(set) var stopped = false

    public init(retryDelay: Duration = .seconds(2), maxAttempts: Int = 4, send: @escaping Send) {
        self.send = send
        self.retryDelay = retryDelay
        self.maxAttempts = maxAttempts
    }

    public func report(_ step: SetupStep, _ state: SetupStepState, detail: String? = nil) {
        enqueue(SetupReport(step, state, detail: detail))
    }

    public func enqueue(_ r: SetupReport) {
        guard !stopped else { return }
        // Replace a waiting (not in-flight) report for the same step.
        let firstWaiting = inFlight ? 1 : 0
        if let i = queue.indices.dropFirst(firstWaiting).last(where: { queue[$0].step == r.step }) {
            queue[i] = r
            if lastSent[r.step] == r { queue.remove(at: i) }
            return
        }
        if queue.last(where: { $0.step == r.step }) == r { return }
        if queue.allSatisfy({ $0.step != r.step }), lastSent[r.step] == r { return }
        queue.append(r)
        if drain == nil { drain = Task { await self.run() } }
    }

    /// Waits until everything queued so far was sent or dropped.
    public func flush() async {
        while let d = drain { await d.value; if drain == d { break } }
    }

    /// A new link (another phone or server): forget what was sent, so every step is reported again.
    public func reset() {
        lastSent = [:]
        queue = []
        stopped = false
    }

    private func run() async {
        while let next = queue.first {
            inFlight = true
            var attempt = 0
            var sent = false
            while attempt < maxAttempts, !stopped {
                attempt += 1
                do {
                    try await send(next)
                    sent = true
                    break
                } catch {
                    if error.isRemoved { stopped = true; break }
                    // Only a network failure is worth retrying; a refused report won't pass next time either.
                    guard error.isNetwork else { break }
                    try? await Task.sleep(for: retryDelay)
                }
            }
            inFlight = false
            if sent { lastSent[next.step] = next; delivered.append(next) }
            if stopped { queue = []; break }
            if !queue.isEmpty { queue.removeFirst() }
        }
        drain = nil
    }
}
