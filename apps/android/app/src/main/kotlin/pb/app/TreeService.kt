package pb.app

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Display
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import kotlinx.coroutines.suspendCancellableCoroutine
import pb.core.Foreground
import pb.core.KeepAwake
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
 *
 * Waking (wake_req): the service's context may start activities from the background, so it starts [WakeActivity]
 * (screen on, unlock prompt), and it holds the screen on with a 1×1 transparent accessibility overlay that has
 * FLAG_KEEP_SCREEN_ON until the keep-awake deadline ([KeepAwake]). The overlay takes no touches and no focus, has no
 * accessibility content and no pixels, so taps, the tree and screenshots go past it.
 */
class TreeService : AccessibilityService() {
    /** Screenshot callbacks land here, and the hardware-buffer copy runs here too (off the main thread). */
    private val shots = Executors.newSingleThreadExecutor { Thread(it, "a11y-shot") }
    private val pacer = ShotPacer(FrameSources.screenshotFloorMs(Build.VERSION.SDK_INT), SystemClock::elapsedRealtime)
    private val main = Handler(Looper.getMainLooper())
    private val keep = KeepAwake()
    private var keepView: View? = null
    private val keepTimer = Runnable { onKeepTimer() }

    override fun onServiceConnected() {
        instance = this
        activity.record()
        PhoneState.update { it.copy(a11y = true) }
        // Paired and on Android 11+: the phone can go online now, without screen sharing. After a restart this (or the
        // boot broadcast to StartReceiver, whichever comes second) is what brings the socket back.
        CaptureService.sync(this)
    }
    override fun onAccessibilityEvent(event: AccessibilityEvent?) { if (event != null) activity.record() }
    override fun onInterrupt() {}
    override fun onDestroy() {
        if (instance === this) instance = null
        PhoneState.update { it.copy(a11y = false) }
        main.removeCallbacks(keepTimer)
        removeKeep()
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

    // ---- waking (main thread) ----

    /**
     * A wake_req's keep-awake part: hold the screen on until [keepAwakeS] from now (each call moves the deadline;
     * 0 releases at once). [turnOn] (a real wake of a dark screen, [pb.core.Wake.plan]): also ask the window manager
     * to turn the screen on as the overlay appears (FLAG_TURN_SCREEN_ON), a second way on besides [WakeActivity]. A
     * keep-awake-only request passes false: an overlay added then never turns the screen on.
     */
    fun keepAwake(keepAwakeS: Int, turnOn: Boolean) {
        val now = SystemClock.elapsedRealtime()
        val deadline = keep.request(now, keepAwakeS)
        main.removeCallbacks(keepTimer)
        if (deadline == null) { removeKeep(); return }
        if (turnOn) removeKeep() // the turn-on flag acts when the window is added
        if (keepView == null) addKeep(turnOn = turnOn)
        main.postDelayed(keepTimer, deadline - now)
    }

    private fun onKeepTimer() {
        val now = SystemClock.elapsedRealtime()
        if (keep.expire(now)) { Log.i(TAG, "keep-awake released"); removeKeep() }
        else keep.deadline?.let { main.postDelayed(keepTimer, it - now) }
    }

    private fun addKeep(turnOn: Boolean) {
        @Suppress("DEPRECATION") // FLAG_TURN_SCREEN_ON: the activity attribute is the main path; this is the backup
        val flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
            WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or (if (turnOn) WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON else 0)
        val lp = WindowManager.LayoutParams(1, 1, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY, flags, PixelFormat.TRANSLUCENT)
            .apply { gravity = Gravity.TOP or Gravity.START; title = "PhoneBridge keep awake" }
        val v = View(this).apply {
            setBackgroundColor(Color.TRANSPARENT)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        }
        runCatching { getSystemService(WindowManager::class.java).addView(v, lp) }
            .onSuccess { keepView = v; Log.i(TAG, "keep-awake on until ${keep.deadline} turnOn=$turnOn") }
            .onFailure { Log.w(TAG, "keep-awake overlay refused", it) }
    }

    private fun removeKeep() {
        val v = keepView ?: return
        keepView = null
        runCatching { getSystemService(WindowManager::class.java).removeView(v) }
    }

    /** Starts [WakeActivity] with this service's background-start exemption. False when Android refused. */
    fun startWake(): Boolean = runCatching {
        startActivity(Intent(this, WakeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or
            Intent.FLAG_ACTIVITY_NO_ANIMATION or Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS))
    }.onFailure { Log.w(TAG, "wake activity refused", it) }.isSuccess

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
        // Cleared in onDestroy, which also removes the keep-awake overlay view: no leak past the service's life.
        @android.annotation.SuppressLint("StaticFieldLeak")
        @Volatile var instance: TreeService? = null
            private set

        /** UI activity across service restarts: when the UI last changed, and a signal to wait for the next change. */
        val activity = UiActivity(SystemClock::elapsedRealtime)
    }
}
