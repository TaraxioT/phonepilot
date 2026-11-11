import Foundation
import os

/// Keeps only the newest screen buffer and when it arrived. `put` is called on ReplayKit's sample thread.
public final class FrameStore<Value>: @unchecked Sendable {
    private let state = OSAllocatedUnfairLock<(Value, Date)?>(uncheckedState: nil)

    public init() {}

    public func put(_ value: Value, at time: Date = Date()) {
        state.withLockUnchecked { $0 = (value, time) }
    }

    public func clear() { state.withLockUnchecked { $0 = nil } }

    /// Waits `settle`, then returns the newest buffer. On a static screen ReplayKit sends nothing new,
    /// so the newest buffer may predate the request; it still shows the current screen.
    public func latest(after settle: Duration) async -> (Value, Date)? {
        if settle > .zero { try? await Task.sleep(for: settle) }
        return state.withLockUnchecked { $0 }
    }
}
