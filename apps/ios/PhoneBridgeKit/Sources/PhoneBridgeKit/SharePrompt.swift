import Foundation

// "Unattended" (2026-11-25, contracts APP_ROUTES.sharePrompt): when PhoneBridge comes to the front while screen sharing
// is off, it brings up iOS's own sheet with the Start Broadcast button by itself and tells the server, so the Clicker
// can press that button for a person who isn't there. This file is the decision only (pure, tested without UI); the
// app presses the picker and posts the reports.

/// `POST /app/share-prompt` body (contracts SharePromptRequest).
public struct SharePromptRequest: Codable, Equatable, Sendable {
    public enum State: String, Codable, Sendable { case shown, stopped }
    public var state: State
    public init(_ state: State) { self.state = state }
}

/// Decides, once per time in front, whether to bring up the Start Broadcast sheet and which report to send.
///
/// One "activation" runs from coming to the front (launch, or back from the background) until the app goes to the
/// background. Becoming inactive is not the end of one: iOS's own sheet (and Control Center, a pulled-down
/// notification) make the app inactive, and treating that as a new activation would bring the sheet up again every
/// time the person cancels it.
///
/// | linked | setupDone | enabled | sharing | presented this activation | sharing seen on this activation | → actions |
/// |---|---|---|---|---|---|---|
/// | no | – | – | – | – | – | none |
/// | yes | – | – | on | – | – | none (remember sharing was on) |
/// | yes | no | – | off | – | no | none |
/// | yes | – | no | off | – | no | none |
/// | yes | yes | yes | off | no | no | present |
/// | yes | yes | yes | off | yes | no | none (cancelled: wait for the next activation) |
/// | yes | yes | yes | off | – | yes | report stopped, then present (once more) |
/// | yes | no / – | – / no | off | – | yes | report stopped |
///
/// `shown` is reported by `pressed(delivered:)`, only once the press reached the picker's button.
public struct SharePrompter: Equatable, Sendable {
    public enum Action: Equatable, Sendable {
        /// Press the broadcast picker's button now.
        case present
        case report(SharePromptRequest.State)
    }

    public struct Conditions: Equatable, Sendable {
        /// Linked to Phonepilot and not removed.
        public var linked: Bool
        /// The screen step of setup was done at least once before and the first-time setup screen is behind us: never
        /// spring a system sheet on someone in the middle of first-time setup.
        public var setupDone: Bool
        /// "Start sharing when PhoneBridge opens" (on by default).
        public var enabled: Bool
        /// The broadcast extension is running (connected, connecting or retrying). Off only when its heartbeat says
        /// stopped or has gone stale.
        public var sharing: Bool

        public init(linked: Bool, setupDone: Bool, enabled: Bool, sharing: Bool) {
            self.linked = linked; self.setupDone = setupDone; self.enabled = enabled; self.sharing = sharing
        }
    }

    /// In front (active or inactive) since the last activation.
    public private(set) var inFront = false
    /// The sheet was asked for in this activation (or since sharing last ended while in front).
    public private(set) var presented = false
    /// Sharing was on at some point in this activation.
    public private(set) var sawSharing = false

    public init() {}

    /// Coming to the front from the background (or at launch).
    public mutating func activated() {
        inFront = true
        presented = false
        sawSharing = false
    }

    /// Gone to the background: the next activation tries again.
    public mutating func backgrounded() {
        inFront = false
        presented = false
        sawSharing = false
    }

    /// Call while the app is active, right after the heartbeat was read and whenever it changes.
    public mutating func update(_ c: Conditions) -> [Action] {
        guard inFront, c.linked else { return [] }
        if c.sharing {
            sawSharing = true
            return []
        }
        var actions: [Action] = []
        if sawSharing {
            // Sharing ended while the app was in front: say so, and bring the sheet up once more.
            sawSharing = false
            presented = false
            actions.append(.report(.stopped))
        }
        if c.setupDone, c.enabled, !presented {
            presented = true
            actions.append(.present)
        }
        return actions
    }

    /// The outcome of a `.present`: `delivered` = the picker's inner button was found, in a window, and sent its
    /// action. Not delivered (iOS changed the picker, or something else was on screen) → no report; the person's own
    /// button stays, and this activation doesn't try again.
    public func pressed(delivered: Bool) -> [Action] {
        delivered && inFront ? [.report(.shown)] : []
    }
}
