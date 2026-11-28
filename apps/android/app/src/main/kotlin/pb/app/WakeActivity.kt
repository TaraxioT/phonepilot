package pb.app

import android.app.Activity
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import pb.core.UnlockPrompt

/**
 * Turns the screen on and brings up the unlock prompt for wake_req, then gets out of the way. Started from
 * [TreeService] (whose context may start activities from the background).
 *
 * Invisible: translucent, no content, no animation, its own task (empty affinity, kept out of Recents). The manifest
 * sets showWhenLocked + turnScreenOn, so starting it turns the display on, also over the lock screen. On resume it
 * asks for the lock screen to go away ([KeyguardManager.requestDismissKeyguard]): a swipe lock is dismissed at once;
 * with a PIN or password Android shows its unlock prompt with the entry focused, which the Clicker then types into.
 * It finishes as soon as that ends (unlocked, cancelled, error), when the screen goes off, or after [HOLD_MS] at most,
 * so the app that was in front is in front again. While it waits behind the prompt it has no window content of its own.
 */
class WakeActivity : Activity() {
    private val main = Handler(Looper.getMainLooper())
    private val giveUp = Runnable { Log.i(TAG, "prompt not answered in ${HOLD_MS} ms: leaving"); leave() }
    private var asked = false
    private val screenOff = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) { leave() }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // The manifest attributes do this already; set again in case a vendor build ignores them.
        setShowWhenLocked(true)
        setTurnScreenOn(true)
        val filter = IntentFilter(Intent.ACTION_SCREEN_OFF)
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(screenOff, filter, RECEIVER_NOT_EXPORTED) else registerReceiver(screenOff, filter)
        main.postDelayed(giveUp, HOLD_MS)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // A newer wake_req while we wait: ask again only if the earlier request already ended, and wait longer. A
        // prompt still up is left alone: asking again would bring it up afresh and clear digits already typed.
        if (!prompt.pending) asked = false
        main.removeCallbacks(giveUp)
        main.postDelayed(giveUp, HOLD_MS)
    }

    override fun onResume() {
        super.onResume()
        if (asked) return
        val km = getSystemService(KeyguardManager::class.java)
        if (!km.isKeyguardLocked) { leave(); return }
        if (!prompt.shouldAsk(locked = true)) return
        asked = true
        prompt.asked(SystemClock.elapsedRealtime())
        Log.i(TAG, "asking for the unlock prompt (secure=${km.isDeviceSecure})")
        km.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() { Log.i(TAG, "unlocked"); prompt.ended(); leave() }
            override fun onDismissCancelled() { Log.i(TAG, "unlock prompt closed"); prompt.ended(); leave() }
            override fun onDismissError() { Log.w(TAG, "unlock prompt failed"); prompt.ended(); leave() }
        })
    }

    override fun onDestroy() {
        if (asked) prompt.ended() // gone without an answer: the next wake_req may ask again
        main.removeCallbacks(giveUp)
        runCatching { unregisterReceiver(screenOff) }
        super.onDestroy()
    }

    private fun leave() {
        if (isFinishing) return
        finish()
        @Suppress("DEPRECATION")
        if (Build.VERSION.SDK_INT >= 34) overrideActivityTransition(OVERRIDE_TRANSITION_CLOSE, 0, 0) else overridePendingTransition(0, 0)
    }

    companion object {
        private const val TAG = "WakeActivity"
        /** Longest we sit behind an unanswered unlock prompt. */
        const val HOLD_MS = 60_000L

        /** The unlock prompt this activity asks for (elapsedRealtime): when, and whether that request is still up. */
        val prompt = UnlockPrompt()
    }
}
