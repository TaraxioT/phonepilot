package pb.app

import android.app.Activity
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.Bundle
import android.util.Log
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager

/**
 * Debug builds only (spike S5): a full-screen surface that logs every touch and key under the
 * logcat tag "S5" in screen pixels, so taps from the BLE digitizer can be checked against targets
 * without touching any other app.
 *   adb shell am start -n <applicationId>/pb.app.TouchTestActivity   (phonepilot.applicationId, default dev.phonepilot.app)
 *   adb logcat -s S5
 */
class TouchTestActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.attributes = window.attributes.apply {
            layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        }
        setContentView(Surface(this))
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
            window.insetsController?.apply {
                hide(WindowInsets.Type.systemBars())
                systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
        }
        Log.i(TAG, "ready")
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        Log.i(TAG, "KEY ${if (event.action == KeyEvent.ACTION_DOWN) "DOWN" else "UP"} ${KeyEvent.keyCodeToString(event.keyCode)} meta=${event.metaState} dev=${event.device?.name}")
        return super.dispatchKeyEvent(event)
    }

    private class Surface(ctx: Context) : View(ctx) {
        private val dot = Paint().apply { color = Color.RED }
        private val trail = ArrayList<Pair<Float, Float>>()
        private var downAt = 0L
        private var moves = 0

        init { setBackgroundColor(Color.WHITE) }

        override fun onTouchEvent(e: MotionEvent): Boolean {
            val dev = e.device?.name
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downAt = e.eventTime; moves = 0; trail.clear()
                    Log.i(TAG, "DOWN x=${e.rawX} y=${e.rawY} p=${e.pointerCount} dev=$dev")
                }
                MotionEvent.ACTION_MOVE -> moves += 1 + e.historySize
                MotionEvent.ACTION_UP -> Log.i(TAG, "UP x=${e.rawX} y=${e.rawY} held=${e.eventTime - downAt}ms moves=$moves dev=$dev")
                MotionEvent.ACTION_POINTER_DOWN -> Log.i(TAG, "POINTER_DOWN count=${e.pointerCount}")
                MotionEvent.ACTION_CANCEL -> Log.i(TAG, "CANCEL")
            }
            trail += e.rawX to e.rawY
            invalidate()
            return true
        }

        override fun onDraw(c: Canvas) {
            c.drawText("S5 touch test — size ${width}x$height", 40f, 120f, Paint().apply { textSize = 48f })
            for ((x, y) in trail) c.drawCircle(x, y, 12f, dot)
        }
    }

    private companion object { const val TAG = "S5" }
}
