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
/// report for a step whose older report hasn't gone out yet replaces it, except a waiting `failed` report: its reason
/// always goes out, and the newer one follows it. Network failures retry a few times; a removed phone stops reporting.
public actor SetupProgressReporter {
    public typealias Send = @Sendable (SetupReport) async throws(AppApiError) -> Void

    private let send: Send
    private let retryDelay: Duration
    private let maxAttempts: Int
    private var lastSent: [SetupStep: SetupReport] = [:]
    /// Waiting reports (the one being sent is `sending`, already out of the queue).
    private var queue: [SetupReport] = []
    private var sending: SetupReport?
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
        guard !stopped else {
            Log.setup.error("dropped \(r.logLine, privacy: .public): this phone was removed, reporting stopped")
            return
        }
        if let i = queue.lastIndex(where: { $0.step == r.step }) {
            if queue[i] == r { return }
            // Replace a waiting report for the same step, unless it is a failure (its reason must reach the server).
            if queue[i].state != .failed {
                Log.setup.debug("replaced waiting \(self.queue[i].logLine, privacy: .public) with \(r.logLine, privacy: .public)")
                queue[i] = r
                // Back to what the server already has (and nothing for the step in flight): nothing to send.
                if lastSent[r.step] == r && sending?.step != r.step { queue.remove(at: i) }
                return
            }
        } else if let s = sending, s.step == r.step {
            if s == r { return }
        } else if lastSent[r.step] == r {
            return
        }
        if r.step.isClickerStep || r.state == .failed {
            Log.setup.notice("queued \(r.logLine, privacy: .public)")
        } else {
            Log.setup.debug("queued \(r.logLine, privacy: .public)")
        }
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
        while !queue.isEmpty, !stopped {
            let next = queue.removeFirst()
            sending = next
            var attempt = 0
            var sent = false
            while attempt < maxAttempts, !stopped {
                attempt += 1
                do {
                    try await send(next)
                    sent = true
                    break
                } catch {
                    Log.setup.error("""
                        send failed \(next.logLine, privacy: .public) attempt \(attempt)/\(self.maxAttempts): \
                        \(error.code, privacy: .public) \(error.status ?? 0) \(error.detail ?? "", privacy: .public)
                        """)
                    if error.isRemoved { stopped = true; break }
                    // Only a network failure is worth retrying; a refused report won't pass next time either.
                    guard error.isNetwork else { break }
                    try? await Task.sleep(for: retryDelay)
                }
            }
            sending = nil
            if sent {
                lastSent[next.step] = next
                delivered.append(next)
                Log.setup.notice("sent \(next.logLine, privacy: .public)")
            } else {
                Log.setup.error("gave up on \(next.logLine, privacy: .public)")
            }
        }
        if stopped {
            if !queue.isEmpty { Log.setup.error("dropped \(self.queue.count) waiting reports: this phone was removed") }
            queue = []
        }
        drain = nil
    }
}

/// The app's front for the reporter: `post` is synchronous and keeps call order (each report is handed to the reporter
/// only after the one posted before it), and `flush` waits until everything posted so far was sent or given up on.
@MainActor public final class SetupReportQueue {
    public let reporter: SetupProgressReporter
    private var tail: Task<Void, Never>?

    public init(_ reporter: SetupProgressReporter) { self.reporter = reporter }

    public func post(_ step: SetupStep, _ state: SetupStepState, detail: String? = nil) {
        let prev = tail, r = reporter, report = SetupReport(step, state, detail: detail)
        tail = Task { await prev?.value; await r.enqueue(report) }
    }

    public func flush() async {
        await tail?.value
        await reporter.flush()
    }
}

extension SetupStep {
    /// The steps of Attach Clicker (the rest are reported by the app every second).
    public var isClickerStep: Bool {
        switch self {
        case .clickerFound, .clickerConnected, .clickerWifi, .clickerOnline, .testTap: true
        default: false
        }
    }
}

extension SetupReport {
    /// `clicker_found failed "detail"`, for the log.
    public var logLine: String { "\(step.rawValue) \(state.rawValue)" + (detail.map { " \"\($0)\"" } ?? "") }
}
