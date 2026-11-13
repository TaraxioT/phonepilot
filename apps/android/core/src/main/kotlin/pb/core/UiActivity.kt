package pb.core

import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import java.util.concurrent.atomic.AtomicLong

/**
 * When the UI last changed, fed by accessibility events. [record] is O(1) and safe from any thread (the
 * accessibility service calls it on the main thread for every event); nothing walks the tree here.
 *
 * [now] is a monotonic clock in ms (SystemClock.elapsedRealtime on the phone, the test scheduler in tests).
 */
class UiActivity(private val now: () -> Long) {
    private val lastEventAt = AtomicLong(Long.MIN_VALUE / 2)
    private val seq = MutableStateFlow(0L)

    /** Increments on every recorded event. Collect it (or use [awaitEventAfter]) to wake on UI changes. */
    val events: StateFlow<Long> = seq.asStateFlow()

    fun record() {
        lastEventAt.set(now())
        seq.update { it + 1 }
    }

    /** Suspends until an event newer than [seen] (a value of [events]) is recorded; returns the new sequence number. */
    suspend fun awaitEventAfter(seen: Long): Long = seq.first { it != seen }

    /** True when no event arrived in the last [quietMs] (no waiting). */
    fun isQuiet(quietMs: Long): Boolean = now() - lastEventAt.get() >= quietMs

    /**
     * Suspends until the UI has been quiet for [quietMs], at most [maxSettleMs] after the call. Returns true when it
     * settled, false when [maxSettleMs] ran out while events kept arriving (video, timers, animations).
     *
     * The quiet window starts no earlier than the call: a request that follows an action must give the UI [quietMs]
     * to start reacting, even when it was idle before. quietMs = 0 returns true at once.
     *
     * No busy loop: each pass sleeps until the earliest moment the answer could change (the quiet window's end or
     * the deadline); events arriving meanwhile just move the window's end, read on the next pass.
     */
    suspend fun awaitQuiet(quietMs: Long, maxSettleMs: Long): Boolean {
        if (quietMs <= 0) return true
        val start = now()
        val deadline = start + maxOf(0L, maxSettleMs)
        while (true) {
            val t = now()
            val quietAt = maxOf(lastEventAt.get(), start) + quietMs
            if (t >= quietAt) return true
            if (t >= deadline) return false
            delay(minOf(quietAt, deadline) - t)
        }
    }
}

/** Matching for phone-side waits: the agent's `nodeLabel` cleaning (whitespace collapsed, trimmed), case-insensitive. */
object TextMatch {
    private val ws = Regex("\\s+")

    fun clean(s: String?): String = s?.replace(ws, " ")?.trim().orEmpty()

    /** True when the node's text or description contains [query]. Password text is already null in the tree. */
    fun matches(node: A11yNode, query: String): Boolean {
        val q = clean(query)
        if (q.isEmpty()) return false
        return clean(node.text).contains(q, ignoreCase = true) || clean(node.desc).contains(q, ignoreCase = true)
    }

    fun any(nodes: List<A11yNode>, query: String): Boolean = nodes.any { matches(it, query) }
}
