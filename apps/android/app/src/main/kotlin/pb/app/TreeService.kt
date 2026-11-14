package pb.app

import android.accessibilityservice.AccessibilityService
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Build
import android.os.SystemClock
import android.util.Log
import android.view.Display
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import kotlinx.coroutines.suspendCancellableCoroutine
import pb.core.Foreground
import pb.core.FrameSources
import pb.core.Shot
import pb.core.ShotPacer
import pb.core.WindowFacts
import pb.core.A11yNode
import pb.core.Normalize
import pb.core.TreeNode
import pb.core.UiActivity
import java.util.concurrent.Executors
import kotlin.coroutines.resume

/**
 * Read-only accessibility service. It never dispatches gestures or actions; on a frame, tree or wait request it
 * flattens the visible windows' node trees into [A11yNode]s (normalized, at most 400).
 *
 * Every UI event (window state/content changes, scrolls, window changes) is only timestamped in [activity]: O(1),
 * no tree walk. Frames and tree reads settle on it, and phone-side waits wake on it.
 */
class TreeService : AccessibilityService() {
    /** Screenshot callbacks land here, and the hardware-buffer copy runs here too (off the main thread). */
    private val shots = Executors.newSingleThreadExecutor { Thread(it, "a11y-shot") }
    private val pacer = ShotPacer(FrameSources.screenshotFloorMs(Build.VERSION.SDK_INT), SystemClock::elapsedRealtime)

    override fun onServiceConnected() {
        instance = this
        activity.record()
        PhoneState.update { it.copy(a11y = true) }
        // Paired and on Android 11+: the phone can go online now, without screen sharing.
        CaptureService.sync(this)
    }
    override fun onAccessibilityEvent(event: AccessibilityEvent?) { if (event != null) activity.record() }
    override fun onInterrupt() {}
    override fun onDestroy() {
        if (instance === this) instance = null
        PhoneState.update { it.copy(a11y = false) }
        CaptureService.sourcesChanged()
        shots.shutdown()
        super.onDestroy()
    }

    /**
     * The whole default display as a software ARGB_8888 bitmap (Android 11+), spaced by the platform's rate limit
     * ([ShotPacer]: waits rather than failing, retries once on INTERVAL_TIME_SHORT). FLAG_SECURE windows come back
     * black, as with screen sharing.
     */
    suspend fun screenshot(): Shot<Bitmap> {
        if (Build.VERSION.SDK_INT < FrameSources.A11Y_SCREENSHOT_MIN_SDK) return Shot.Failed(-1)
        return pacer.take { takeOnce() }
    }

    @androidx.annotation.RequiresApi(30)
    private suspend fun takeOnce(): Shot<Bitmap> = suspendCancellableCoroutine { cont ->
        takeScreenshot(Display.DEFAULT_DISPLAY, shots, object : TakeScreenshotCallback {
            override fun onSuccess(result: ScreenshotResult) {
                val hb = result.hardwareBuffer
                val shot = try {
                    // A HARDWARE bitmap can't be read pixel by pixel (encode, OCR, luma): copy it to software memory.
                    val hw = Bitmap.wrapHardwareBuffer(hb, result.colorSpace)
                    val sw = hw?.copy(Bitmap.Config.ARGB_8888, false)
                    hw?.recycle()
                    if (sw != null) Shot.Ok(sw) else Shot.Failed(ERROR_COPY)
                } catch (e: Exception) {
                    Log.w(TAG, "screenshot copy failed", e); Shot.Failed(ERROR_COPY)
                } finally {
                    hb.close()
                }
                if (cont.isActive) cont.resume(shot) else (shot as? Shot.Ok)?.value?.recycle()
            }
            override fun onFailure(errorCode: Int) {
                cont.resume(if (errorCode == ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT) Shot.TooSoon else Shot.Failed(errorCode))
            }
        })
    }

    data class Snapshot(val nodes: List<A11yNode>, val fg: String?)

    /** The active app's nodes first (then other apps, system bars, keyboard last), capped at 400; and the foreground package. */
    fun snapshot(screenW: Int, screenH: Int): Snapshot {
        val wins = runCatching { windows.toList() }.getOrDefault(emptyList())
        val facts = wins.associateWith(::facts)
        val ordered = Foreground.order(wins) { facts.getValue(it) }
        val roots = ordered.mapNotNull { it.root }.ifEmpty { listOfNotNull(rootInActiveWindow) }
        val fg = Foreground.pick(facts.values.toList()) ?: rootInActiveWindow?.packageName?.toString()
        return Snapshot(Normalize.flatten(roots.map(::Node), screenW, screenH), fg)
    }

    /** Just the foreground package (cheap: no tree walk). */
    fun foreground(): String? = runCatching { Foreground.pick(windows.map(::facts)) }.getOrNull()
        ?: rootInActiveWindow?.packageName?.toString()

    private fun facts(w: AccessibilityWindowInfo) = WindowFacts(
        type = w.type, active = w.isActive, focused = w.isFocused, layer = w.layer,
        pkg = runCatching { w.root?.packageName?.toString() }.getOrNull(),
    )

    private class Node(private val n: AccessibilityNodeInfo) : TreeNode {
        private val r = Rect().also { n.getBoundsInScreen(it) }
        override val left get() = r.left
        override val top get() = r.top
        override val right get() = r.right
        override val bottom get() = r.bottom
        // Password fields report their text as dots; never read them beyond what the screen shows.
        override val text: String? get() = if (n.isPassword) null else n.text?.toString()
        override val desc: String? get() = n.contentDescription?.toString()
        override val cls: String get() = n.className?.toString() ?: "android.view.View"
        override val clickable get() = n.isClickable
        override val editable get() = n.isEditable
        override val visible get() = n.isVisibleToUser
        override val checkable get() = n.isCheckable
        @Suppress("DEPRECATION") // getChecked() (tri-state) is API 36+; isChecked still answers on every version
        override val checked get() = n.isChecked
        override val selected get() = n.isSelected
        override val focused get() = n.isFocused // input focus, not accessibility focus
        override val enabled get() = n.isEnabled
        override val children: List<TreeNode>
            get() = (0 until n.childCount).mapNotNull { n.getChild(it) }.map(::Node)
    }

    companion object {
        private const val TAG = "TreeService"
        private const val ERROR_COPY = -2
        @Volatile var instance: TreeService? = null
            private set

        /** UI activity across service restarts: when the UI last changed, and a signal to wait for the next change. */
        val activity = UiActivity(SystemClock::elapsedRealtime)
    }
}
