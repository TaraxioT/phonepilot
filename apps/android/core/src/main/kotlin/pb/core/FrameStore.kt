package pb.core

import kotlinx.coroutines.delay

/**
 * Holds only the newest captured image and when it arrived (same semantics as the iOS FrameStore).
 * A frame request waits `settleMs` so the screen can finish reacting to the last action, then uses the
 * newest image. If nothing new arrived (static screen), the previous image is still the current screen.
 *
 * Thread-safe: [put] is called from the capture thread, [latest] from the socket's coroutine.
 * [onEvict] releases an image once it is replaced (e.g. `Image.close()`); it never runs while [latest]'s
 * block is using that image.
 */
class FrameStore<T : Any>(private val now: () -> Long, private val onEvict: (T) -> Unit = {}) {
    private val lock = Any()
    private var item: T? = null
    private var arrivedAt = 0L

    fun put(next: T) = synchronized(lock) {
        item?.let(onEvict)
        item = next
        arrivedAt = now()
    }

    fun clear() = synchronized(lock) {
        item?.let(onEvict)
        item = null
    }

    val isEmpty: Boolean get() = synchronized(lock) { item == null }

    /** Waits [settleMs], then runs [use] on the newest image and its arrival time. Null if nothing was captured. */
    suspend fun <R> latest(settleMs: Long, use: (image: T, arrivedAt: Long) -> R): R? {
        if (settleMs > 0) delay(settleMs)
        return synchronized(lock) { item?.let { use(it, arrivedAt) } }
    }
}
