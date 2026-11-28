import Darwin
import Foundation
import os

/// Extension health the app shows, written by the broadcast extension into App Group defaults.
public struct BroadcastStats: Codable, Equatable, Sendable {
    public var state: String = "starting"
    public var connected = false
    public var framesServed = 0
    public var lastFrameAt: Date?
    public var lastEncodeMs: Double = 0
    public var lastOcrMs: Double = 0
    public var footprintMB: Double = 0
    public var peakFootprintMB: Double = 0
    /// Headroom before jetsam (iOS); footprint + this ≈ the extension's limit.
    public var availableMB: Double?
    public var startedAt = Date()
    public var updatedAt = Date()
    public var lastError: String?

    static let key = "broadcast.stats"

    public static func load(from defaults: UserDefaults) -> BroadcastStats? {
        defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(BroadcastStats.self, from: $0) }
    }
}

public enum MemoryProbe {
    /// `phys_footprint`, the number jetsam compares with the extension's limit.
    public static func footprintBytes() -> UInt64 {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let kr = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
        }
        return kr == KERN_SUCCESS ? info.phys_footprint : 0
    }

    public static func footprintMB() -> Double { Double(footprintBytes()) / 1_048_576 }

    /// Bytes left before jetsam (iOS only); footprint + this ≈ the process limit.
    public static func availableBytes() -> UInt64? {
        #if os(iOS)
        return UInt64(os_proc_available_memory())
        #else
        return nil
        #endif
    }
}

/// Updates `BroadcastStats` and, when `logURL` is set, appends a CSV row per event (used by spike S3).
public final class BroadcastStatsWriter: @unchecked Sendable {
    private let defaults: UserDefaults
    private let probe: @Sendable () -> UInt64
    private let available: @Sendable () -> UInt64?
    /// Why the CSV log could not be opened, if it couldn't.
    public private(set) var logError: String?
    private let lock = NSLock()
    private var stats = BroadcastStats()
    private var log: FileHandle?
    private var logBytes = 0
    private static let maxLogBytes = 8 * 1024 * 1024

    public static let csvHeader = "ts,event,footprintMB,availMB,encodeMs,ocrMs,bytes,encodeMB,ocrMB,detail"

    public init(defaults: UserDefaults, probe: @escaping @Sendable () -> UInt64 = MemoryProbe.footprintBytes,
                available: @escaping @Sendable () -> UInt64? = MemoryProbe.availableBytes, logURL: URL?) {
        self.defaults = defaults
        self.probe = probe
        self.available = available
        guard let logURL else { return }
        do {
            try FileManager.default.createDirectory(at: logURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            if !FileManager.default.fileExists(atPath: logURL.path) {
                try Data((Self.csvHeader + "\n").utf8).write(to: logURL)
            }
            let handle = try FileHandle(forWritingTo: logURL)
            try handle.seekToEnd()
            log = handle
        } catch {
            logError = "metrics log: \(error.localizedDescription)"
        }
    }

    public func started() {
        let err = logError
        update(event: "start") { $0 = BroadcastStats(); $0.lastError = err }
    }

    public func state(_ s: HubClient.State) {
        // The app brings up the Start Broadcast sheet by itself only once sharing has worked here (SharePrompter).
        if case .connected = s { defaults.set(true, forKey: SharedConfig.sharedOnceKey) }
        update(event: "state", detail: "\(s)") {
            switch s {
            case .connecting: $0.state = "connecting"; $0.connected = false
            case .connected: $0.state = "connected"; $0.connected = true; $0.lastError = nil
            case .waiting(let retry, let reason): $0.state = "retrying in \(Int(retry)) s"; $0.connected = false; $0.lastError = reason
            case .stopped: $0.state = "stopped"; $0.connected = false
            case .removed: $0.state = "removed"; $0.connected = false; $0.lastError = AppApiError.removedMessage
            }
        }
    }

    public func frameServed(_ t: FrameServer.Timing) {
        update(event: "frame", timing: t) {
            $0.framesServed += 1
            $0.lastFrameAt = Date()
            $0.lastEncodeMs = t.encodeMs
            $0.lastOcrMs = t.ocrMs
        }
    }

    public func error(_ message: String) { update(event: "error", detail: message) { $0.lastError = message } }

    /// A one-off lifecycle marker with the current footprint (e.g. first buffer).
    public func note(_ event: String, detail: String = "") { update(event: event, detail: detail) { _ in } }

    /// Periodic memory sample.
    public func sample() { update(event: "sample") { _ in } }

    public func flush() { lock.withLock { try? log?.synchronize() } }

    private func update(event: String, timing: FrameServer.Timing? = nil, detail: String = "", _ change: (inout BroadcastStats) -> Void) {
        let mb = Double(probe()) / 1_048_576
        let avail = available().map { Double($0) / 1_048_576 }
        lock.withLock {
            change(&stats)
            stats.footprintMB = mb
            stats.availableMB = avail
            stats.peakFootprintMB = max(stats.peakFootprintMB, mb)
            stats.updatedAt = Date()
            if let data = try? JSONEncoder().encode(stats) { defaults.set(data, forKey: BroadcastStats.key) }
            guard let log, logBytes < Self.maxLogBytes else { return }
            let ts = Int64(Date().timeIntervalSince1970 * 1000)
            let f = { (v: Double) in String(format: "%.1f", v) }
            let clean = detail.replacingOccurrences(of: ",", with: ";").replacingOccurrences(of: "\n", with: " ")
            let cols: [String] = [
                "\(ts)", event, f(mb), avail.map(f) ?? "",
                timing.map { f($0.encodeMs) } ?? "", timing.map { f($0.ocrMs) } ?? "", timing.map { "\($0.bytes)" } ?? "",
                timing.map { f($0.encodeMB) } ?? "", timing.map { f($0.ocrMB) } ?? "", clean,
            ]
            let row = cols.joined(separator: ",") + "\n"
            log.write(Data(row.utf8))
            logBytes += row.utf8.count
        }
    }
}
