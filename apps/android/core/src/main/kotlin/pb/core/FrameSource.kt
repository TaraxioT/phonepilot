package pb.core

import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Where a frame's pixels come from. */
enum class FrameSource { accessibility, projection }

/**
 * Frame source selection. On Android 11+ (API 30) the accessibility service can take screenshots itself
 * (`AccessibilityService.takeScreenshot`), so no screen sharing is needed; MediaProjection is the fallback for
 * Android 10 or when the user turned the service off.
 */
object FrameSources {
    const val A11Y_SCREENSHOT_MIN_SDK = 30

    /** Screenshots without screen sharing are possible right now. */
    fun a11yScreenshots(sdk: Int, a11yServiceOn: Boolean): Boolean = sdk >= A11Y_SCREENSHOT_MIN_SDK && a11yServiceOn

    /** The source for the next frame, or null when there is none (the phone answers `not_broadcasting`). */
    fun pick(sdk: Int, a11yServiceOn: Boolean, projecting: Boolean): FrameSource? = when {
        a11yScreenshots(sdk, a11yServiceOn) -> FrameSource.accessibility
        projecting -> FrameSource.projection
        else -> null
    }

    /** Whether the phone service (socket + hello) should run: paired and some source exists. */
    fun shouldRun(paired: Boolean, sdk: Int, a11yServiceOn: Boolean, projecting: Boolean): Boolean =
        paired && pick(sdk, a11yServiceOn, projecting) != null

    /**
     * The platform's minimum spacing between takeScreenshot calls: 1 s when the API arrived (Android 11), 333 ms
     * from Android 14. A device that enforces more is caught by [ShotPacer]'s retry.
     */
    fun screenshotFloorMs(sdk: Int): Long = if (sdk >= 34) 333L else MAX_FLOOR_MS

    const val MAX_FLOOR_MS = 1_000L
}

/** One screenshot attempt's outcome. */
sealed interface Shot<out T> {
    data class Ok<T>(val value: T) : Shot<T>
    /** The platform's rate limit (`ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT`). */
    data object TooSoon : Shot<Nothing>
    data class Failed(val code: Int) : Shot<Nothing>
}

/**
 * Spaces screenshot calls by the platform floor: one call at a time, each at least [floorMs] (+ a small margin)
 * after the last accepted one. If the platform still says too soon (a stricter floor than assumed, or a call made
 * elsewhere), it waits [maxFloorMs] from the last accepted call, retries once, and keeps the stricter floor from then
 * on. Pure: [now] and kotlinx `delay` make it testable on virtual time.
 */
class ShotPacer(floorMs: Long, private val now: () -> Long, private val maxFloorMs: Long = FrameSources.MAX_FLOOR_MS) {
    var floorMs: Long = floorMs
        private set
    private var lastAt: Long? = null
    private val lock = Mutex()

    /** How long a call at [at] must wait. */
    fun waitMs(at: Long): Long = lastAt?.let { (it + floorMs + MARGIN_MS - at).coerceAtLeast(0) } ?: 0

    suspend fun <T> take(attempt: suspend () -> Shot<T>): Shot<T> = lock.withLock {
        delay(waitMs(now()))
        val t1 = now()
        val first = attempt()
        // Any answer but TooSoon means the platform accepted (and stamped) the call.
        if (first !is Shot.TooSoon) { lastAt = t1; return@withLock first }
        floorMs = maxOf(floorMs, maxFloorMs)
        val since = lastAt ?: t1
        delay((since + maxFloorMs + MARGIN_MS - now()).coerceAtLeast(MARGIN_MS))
        val t2 = now()
        val second = attempt()
        if (second !is Shot.TooSoon) lastAt = t2
        second
    }

    companion object {
        /** Our clock reads a little before the platform stamps the call. */
        const val MARGIN_MS = 20L
    }
}
