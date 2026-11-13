package pb.core

/**
 * Keeps the phone socket honest. A socket can stay "open" after the network went away (half-open TCP), and the hub
 * then sees no frames. The app pings every [pingIntervalMs]; the hub answers "pong". If nothing at all arrives within
 * [pongTimeoutMs] of a ping, the socket is dead and must be replaced. Pure: the caller passes the clock.
 */
class Liveness(private val pingIntervalMs: Long = 10_000, private val pongTimeoutMs: Long = 8_000) {
    enum class Action { NONE, PING, DEAD }

    private var lastHeardMs = 0L
    private var pingSentMs: Long? = null

    /** The socket just opened. */
    fun opened(nowMs: Long) { lastHeardMs = nowMs; pingSentMs = null }

    /** Anything arrived (a pong, a frame request, a clipboard message). */
    fun heard(nowMs: Long) { lastHeardMs = nowMs; pingSentMs = null }

    /** Call about once a second. PING: send "ping" now. DEAD: drop the socket and reconnect. */
    fun tick(nowMs: Long): Action {
        val sent = pingSentMs
        if (sent != null) return if (nowMs - sent >= pongTimeoutMs) Action.DEAD else Action.NONE
        if (nowMs - lastHeardMs >= pingIntervalMs) { pingSentMs = nowMs; return Action.PING }
        return Action.NONE
    }
}
