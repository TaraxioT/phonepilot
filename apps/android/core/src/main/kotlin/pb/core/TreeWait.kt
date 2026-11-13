package pb.core

import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull

/** One read of the accessibility tree. [w]/[h] = screen px. */
data class TreeRead(val w: Int, val h: Int, val a11y: List<A11yNode>, val fg: String?)

/** The phone's accessibility tree: present only while the accessibility service runs. */
interface TreeSource {
    val activity: UiActivity
    /** Walks the tree now (blocking, a few ms to tens of ms). */
    fun read(): TreeRead
}

/**
 * Phone-side wait: reads the tree once, then again only after accessibility events, until a node's text or
 * description contains the query (or, with absent, none does) or the timeout runs out. Re-reads are debounced to at
 * most one tree walk per [minWalkMs]; between events nothing runs. Cancelling the caller cancels the wait.
 */
class TreeWait(private val now: () -> Long, private val minWalkMs: Long = 100) {
    data class Outcome(val hit: Boolean, val read: TreeRead, val walks: Int)

    suspend fun await(src: TreeSource, query: String, absent: Boolean, timeoutMs: Long): Outcome {
        val deadline = now() + timeoutMs
        fun met(r: TreeRead) = TextMatch.any(r.a11y, query) != absent
        var seen = src.activity.events.value
        var read = src.read()
        var walkedAt = now()
        var walks = 1
        if (met(read)) return Outcome(true, read, walks)
        while (true) {
            val left = deadline - now()
            if (left <= 0) return Outcome(false, read, walks)
            withTimeoutOrNull(left) { src.activity.awaitEventAfter(seen) } ?: return Outcome(false, read, walks)
            // A burst of events: wait out the debounce so one walk covers it (but never past the deadline).
            val gap = minOf(walkedAt + minWalkMs, deadline) - now()
            if (gap > 0) delay(gap)
            seen = src.activity.events.value // events during the walk below trigger another one
            read = src.read()
            walkedAt = now()
            walks++
            if (met(read)) return Outcome(true, read, walks)
        }
    }
}
