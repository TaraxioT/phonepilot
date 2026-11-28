import Foundation

/// The test tap's target, as the attach flow waits on it. The target is armed when it appears, BEFORE the tap is asked
/// for: the Phonepilot Keyboard taps and only then acks, so the tap reaches the screen before `POST /app/test-tap` returns.
/// A hit in between is kept and counts when the flow starts waiting (found on the first real iPhone: the waiter was set
/// up after the ack, so a tap that landed was reported as "didn't reach the screen").
@MainActor
public final class TestTapLatch {
    private var armed = false
    private var hit = false
    private var waiter: CheckedContinuation<Bool, Never>?
    private var waitId = 0

    public init() {}

    /// The target is on screen: forget any earlier hit and start counting.
    public func arm() {
        finish(false)
        armed = true
        hit = false
    }

    /// The target was tapped. Ignored unless armed (a stray tap before the target appeared doesn't count).
    public func tapped() {
        guard armed else { return }
        hit = true
        finish(true)
    }

    /// Stop waiting (the sheet closed): the current wait answers false, and nothing counts until the next `arm()`.
    public func cancel() {
        armed = false
        hit = false
        finish(false)
    }

    /// True once the armed target was tapped (also when that happened before this call), false after `timeout` or a
    /// `cancel()`. `sleep` is injectable for tests.
    public func wait(timeout: Duration,
                     sleep: @escaping @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) }) async -> Bool {
        guard armed else { return false }
        if hit { return true }
        finish(false)
        waitId += 1
        let mine = waitId
        return await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
            waiter = c
            Task { @MainActor [weak self] in
                await sleep(timeout)
                guard let self, self.waitId == mine else { return }
                self.finish(false)
            }
        }
    }

    private func finish(_ value: Bool) {
        waiter?.resume(returning: value)
        waiter = nil
    }
}
