package pb.core

/** Reconnect delays: 1 s, doubling, capped at 30 s; [reset] after a successful connect. */
class Backoff(private val firstMs: Long = 1_000, private val maxMs: Long = 30_000) {
    private var nextMs = firstMs

    fun next(): Long = nextMs.also { nextMs = minOf(nextMs * 2, maxMs) }

    fun reset() { nextMs = firstMs }
}
