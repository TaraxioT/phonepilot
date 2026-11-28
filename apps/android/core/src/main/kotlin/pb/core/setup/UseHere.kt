package pb.core.setup

import kotlinx.coroutines.delay

/** The server calls behind "Use it here" (POST /app/use-clicker) and the check that follows (GET /app/status). */
interface UseServer {
    suspend fun useClicker(): RigStatus
    suspend fun status(): RigStatus
}

/**
 * "Use it here" (decisions §4.4): the server moves the Clicker to this phone (set_mode across kinds, select_phone within
 * a kind on fw ≥ 0.3.0); the Clicker restarts under this phone's Bluetooth identity and this phone reconnects to it by
 * itself. Then wait until the server says it is connected here.
 */
object UseHere {
    sealed interface Result {
        /** The Clicker serves this phone and is connected. */
        data class Connected(val status: RigStatus) : Result
        /** Switched on the server, but not connected over Bluetooth yet. */
        data class Waiting(val status: RigStatus, val text: String) : Result
        /** The server said no (a task is running, old firmware, no Clicker). */
        data class Refused(val text: String) : Result
    }

    const val NOT_YET = "The Phonepilot Keyboard is set to this phone but hasn't connected yet. Keep it close: it connects by itself."

    suspend fun run(server: UseServer, timeoutMs: Long = 90_000, pollMs: Long = 2_000, onStatus: (RigStatus) -> Unit = {}): Result {
        var r = try { server.useClicker() } catch (e: AppApiException) {
            return Result.Refused(ClickerCard.explainUseError(e.code, e.message))
        }
        onStatus(r)
        var waited = 0L
        while (!ClickerCard.connectedHere(r)) {
            if (waited >= timeoutMs) return Result.Waiting(r, NOT_YET)
            delay(pollMs)
            waited += pollMs
            runCatching { server.status() }.onSuccess { r = it; onStatus(it) }
        }
        return Result.Connected(r)
    }
}
