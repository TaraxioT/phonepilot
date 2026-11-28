package pb.app.ui

import android.content.Context
import android.content.Intent
import android.os.Build
import android.view.WindowManager
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import pb.core.setup.StepWords
import pb.core.setup.TapCheck
import pb.core.setup.TapOutcome
import pb.core.setup.TestTapper

/** What the UI needs from the Activity (system dialogs, settings pages, the code scanner). */
interface Host {
    /** One press: every permission dialog and settings page still needed, back to back. */
    fun allowPermissions()
    /** "Let the AI see the screen": this app's accessibility page (Android 11+), or screen sharing on Android 10. */
    fun openScreenAccess()
    fun scanCode()
    fun open(intent: Intent): Boolean
    fun openUrl(url: String)
    fun enableBluetooth()
    fun openAppInfo()
}

/** Every touch-down the Activity sees, with the input device's name, for the test tap. */
object TouchProbe {
    data class Touch(val rawX: Float, val rawY: Float, val device: String?, val atMs: Long)
    private val flow = MutableSharedFlow<Touch>(extraBufferCapacity = 8)
    val touches = flow.asSharedFlow()
    fun emit(t: Touch) { flow.tryEmit(t) }
}

/**
 * The test tap's screen side ([TestTapper]): the attach screen registers its target (centre and radius in screen
 * pixels, and the real screen size), the Clicker taps its centre through Phonepilot, and the Activity's touches tell
 * whether it landed. The Clicker's touches carry its Bluetooth name as the input device.
 */
object TapTarget : TestTapper {
    data class Spot(val cx: Float, val cy: Float, val radius: Float, val screenW: Int, val screenH: Int)

    private val spot = MutableStateFlow<Spot?>(null)

    fun place(s: Spot?) { spot.value = s }

    override suspend fun run(tap: suspend (x: Double, y: Double) -> Unit): TapOutcome {
        val s = withTimeoutOrNull(5_000) { spot.filterNotNull().first() }
            ?: return TapOutcome.Missed("Keep Phonepilot open on this phone during the test tap, then try again.")
        val w = s.screenW.toDouble()
        val h = s.screenH.toDouble()
        return coroutineScope {
            // Listen before sending, so a fast tap isn't missed.
            val touch = async(start = CoroutineStart.UNDISPATCHED) {
                withTimeoutOrNull(8_000) { TouchProbe.touches.first { TapCheck.fromClicker(it.device) } }
            }
            try { tap(s.cx / w, s.cy / h) } catch (e: Exception) { touch.cancel(); throw e }
            val t = touch.await() ?: return@coroutineScope TapOutcome.Missed("The tap didn't reach this phone. Keep the Phonepilot Keyboard close and try again.")
            if (TapCheck.hit(TapCheck.Target(s.cx / w, s.cy / h, s.radius / w), t.rawX / w, t.rawY / h, w / h)) TapOutcome.Landed
            else TapOutcome.Missed(StepWords.TAP_MISSED)
        }
    }
}

/** The display's full size in pixels (the Clicker's touch area is the whole screen, bars included). */
fun realScreenSize(ctx: Context): Pair<Int, Int> {
    val wm = ctx.getSystemService(WindowManager::class.java)
    if (Build.VERSION.SDK_INT >= 30) {
        val b = wm.maximumWindowMetrics.bounds
        return b.width() to b.height()
    }
    val p = android.graphics.Point()
    @Suppress("DEPRECATION") wm.defaultDisplay.getRealSize(p)
    return p.x to p.y
}
