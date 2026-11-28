import Foundation

// What the home screen says, derived from `/app/status` and `/app/activity` (pure, so it is tested without UI).

/// Dotted version ≥ `min` (missing parts = 0, non-numeric parts = 0, nil = false), like contracts' `fwAtLeast`.
public func fwAtLeast(_ fw: String?, _ min: String) -> Bool {
    guard let fw, !fw.isEmpty else { return false }
    let a = fw.split(whereSeparator: { ".+-".contains($0) }).map { Int($0) ?? 0 }
    let b = min.split(separator: ".").map { Int($0) ?? 0 }
    for i in 0..<max(a.count, b.count, 3) {
        let d = (i < a.count ? a[i] : 0) - (i < b.count ? b[i] : 0)
        if d != 0 { return d > 0 }
    }
    return true
}

public enum ClickerFirmware {
    /// Same-kind switching, setup claim and in-app iPhone attach need this version (contracts CLICKER_FEATURES_FW).
    public static let features = "0.3.0"

    /// The Clicker's Bluetooth name as iPhone Settings lists it in mouse mode: "Phonepilot Keyboard F429-A" (fw ≥ 0.3.7),
    /// "Tappet Keyboard F429-A" (0.3.6), "Clicker-F429-A" (0.3.0–0.3.5) or "PhoneBridge-F429-A" (older, or fw unknown).
    /// Takes the id from the server's display name or the hello name, any generation ("Phonepilot Keyboard F429",
    /// "Tappet Keyboard F429", "Clicker F429", "Clicker-F429"; `ClickerBleName.id(from:)`). nil for any other name (one the
    /// owner chose), which has no id to go on.
    public static func bluetoothName(displayName: String, fw: String?) -> String? {
        guard let id = ClickerBleName.id(from: displayName) else { return nil }
        return ClickerBleName.full(id: id, mode: "A", fw: fw)
    }

    /// What to tap in Settings → Bluetooth when the exact name is unknown. Every generation's mouse identity ends in -A.
    public static let bluetoothNameFallback = "the entry ending in -A (Phonepilot Keyboard …-A, or Tappet Keyboard …-A or Clicker-…-A on an older Keyboard)"

    /// The names iOS may still list a renamed Keyboard under, from before its update: a 0.3.7+ name's earlier forms
    /// ("Phonepilot Keyboard F429-A" → "Tappet Keyboard F429-A or Clicker-F429-A") and a 0.3.6 name's
    /// ("Tappet Keyboard F429-A" → "Clicker-F429-A"). nil for any other name.
    public static func formerBluetoothName(_ bluetoothName: String) -> String? {
        guard let id = ClickerBleName.id(from: bluetoothName), let mode = bluetoothName.last else { return nil }
        if bluetoothName.hasPrefix(ClickerBleName.prefix + " ") { return "Tappet Keyboard \(id)-\(mode) or Clicker-\(id)-\(mode)" }
        if bluetoothName.hasPrefix("Tappet Keyboard ") { return "Clicker-\(id)-\(mode)" }
        return nil
    }
}

/// The Clicker card on the home screen.
public enum ClickerCard: Equatable, Sendable {
    /// No Clicker attached to this phone: "No Clicker" + Attach Clicker.
    case none
    /// Serving this phone and connected over Bluetooth: "Attached · connected".
    case connected(name: String)
    /// Serving this phone, but the Bluetooth part isn't done ("Finish attaching the Clicker" + Finish).
    case finishing(name: String, pending: Bool)
    /// Serving this phone; it restarts as this iPhone's mouse.
    case switching(name: String)
    /// Attached, but serving another phone now: "Clicker on <phone>" + Use it here.
    case elsewhere(name: String, phone: String, busy: Bool)
    /// Attached, serving no phone: "Clicker isn't in use" + Use it here.
    case idle(name: String)
    /// Attached, but the server can't reach it.
    case offline(name: String)

    public static let mouseMode = "abs_mouse"

    public init(_ s: RigStatus) {
        guard let clicker = s.clicker else { self = .none; return }
        let name = clicker.name
        let served = s.phones?.first { $0.active }
        if !s.bridge.online { self = .offline(name: name); return }
        guard let served else { self = .idle(name: name); return }
        if let you = s.you, served.id != you {
            self = .elsewhere(name: name, phone: served.name, busy: s.activeRunId != nil)
            return
        }
        if s.me?.clickerConnected == true { self = .connected(name: name); return }
        if let mode = s.bridge.mode, mode != Self.mouseMode { self = .switching(name: name); return }
        self = .finishing(name: name, pending: s.me?.attach == "pending")
    }

    public var name: String? {
        switch self {
        case .none: nil
        case .connected(let n), .finishing(let n, _), .switching(let n), .elsewhere(let n, _, _), .idle(let n), .offline(let n): n
        }
    }

    /// The line under the Clicker's name.
    public var line: String {
        switch self {
        case .none: "No Phonepilot Keyboard"
        case .connected: "Attached · connected"
        case .finishing(_, let pending): pending ? "Finish attaching the Phonepilot Keyboard" : "Attached · not connected. Keep it close to this phone."
        case .switching: "Switching to this phone…"
        case .elsewhere(_, let phone, let busy): busy ? "Phonepilot Keyboard on \(phone) · the AI is working there" : "Phonepilot Keyboard on \(phone)"
        case .idle: "Not in use on any phone"
        case .offline: "Phonepilot Keyboard offline"
        }
    }

    public enum Action: Equatable, Sendable { case attach, finish, useHere }

    /// The one action the card offers.
    public var action: Action? {
        switch self {
        case .none: .attach
        case .finishing: .finish
        case .elsewhere(_, _, let busy): busy ? nil : .useHere
        case .idle: .useHere
        case .connected, .switching, .offline: nil
        }
    }

    public var glyph: GlyphState {
        switch self {
        case .none: .none
        case .connected, .finishing, .switching, .offline: .attached
        case .elsewhere, .idle: .elsewhere
        }
    }

    public enum GlyphState: Equatable, Sendable { case none, attached, elsewhere }

    /// Firmware note shown under the state, only where the old firmware is what limits the person.
    public static func updateNote(_ s: RigStatus) -> String? {
        guard let clicker = s.clicker, let fw = clicker.fw, !fwAtLeast(fw, ClickerFirmware.features) else { return nil }
        let otherIPhone = s.phones?.contains { $0.id != s.you && $0.platform == "ios" } ?? false
        if otherIPhone { return "Update the Phonepilot Keyboard to \(ClickerFirmware.features) to switch between two iPhones (or two Android phones)." }
        if case .finishing = ClickerCard(s) { return "Update the Phonepilot Keyboard to \(ClickerFirmware.features) to attach it from this app." }
        return nil
    }
}

/// "What the AI is doing now".
public struct ActivityLine: Equatable, Sendable {
    public enum Kind: Equatable, Sendable { case idle, starting, working, needsYou, done, failed, stopped }
    public var kind: Kind
    /// The task, as the person typed it.
    public var task: String?
    public var line: String
    /// "Step 04 · 1:12" while working; "4 steps · 1:12" when finished.
    public var meta: String?

    public init(kind: Kind, task: String?, line: String, meta: String?) {
        self.kind = kind; self.task = task; self.line = line; self.meta = meta
    }

    /// `now` and the run's times are epoch milliseconds.
    public init(_ a: AppActivity, now: Int64) {
        guard let r = a.run else { self.init(kind: .idle, task: nil, line: "Nothing right now", meta: nil); return }
        let task = r.prompt.map(Self.oneLine).flatMap { $0.isEmpty ? nil : $0 }
        let last = r.last.map(Self.oneLine).flatMap { $0.isEmpty ? nil : $0 }
        let elapsed = Self.clock(ms: (r.endedAt ?? now) - r.startedAt)
        let steps = r.step == 1 ? "1 step" : "\(r.step) steps"
        switch r.status {
        case "queued":
            self.init(kind: .starting, task: task, line: "Starting…", meta: nil)
        case "running":
            self.init(kind: .working, task: task, line: last ?? "Working…", meta: "Step \(Self.pad(r.step)) · \(elapsed)")
        case "waiting_approval":
            self.init(kind: .needsYou, task: task, line: "Needs your OK on the computer", meta: "Step \(Self.pad(r.step)) · \(elapsed)")
        case "succeeded":
            self.init(kind: .done, task: task, line: "Done: \(last ?? task ?? "the task")", meta: "\(steps) · \(elapsed)")
        case "failed":
            self.init(kind: .failed, task: task, line: last.map { "Stopped: \($0)" } ?? "Stopped before it finished", meta: "\(steps) · \(elapsed)")
        default:
            self.init(kind: .stopped, task: task, line: "Stopped", meta: "\(steps) · \(elapsed)")
        }
    }

    public var isLive: Bool { kind == .working || kind == .starting || kind == .needsYou }

    static func oneLine(_ s: String) -> String {
        s.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    }

    static func pad(_ n: Int) -> String { n < 10 ? "0\(n)" : "\(n)" }

    /// m:ss, or h:mm:ss from an hour.
    static func clock(ms: Int64) -> String {
        let s = max(0, Int(ms / 1000))
        let h = s / 3600, m = (s % 3600) / 60, sec = s % 60
        let ss = sec < 10 ? "0\(sec)" : "\(sec)"
        if h > 0 { return "\(h):\(m < 10 ? "0\(m)" : "\(m)"):\(ss)" }
        return "\(m):\(ss)"
    }
}
