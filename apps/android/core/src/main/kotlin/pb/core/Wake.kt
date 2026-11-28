package pb.core

import kotlinx.coroutines.delay

/** What the phone knows about its screen: interactive, lock screen up, a PIN / pattern / password set. */
data class ScreenFacts(val screenOn: Boolean, val locked: Boolean, val secure: Boolean) {
    fun message() = PhoneState(screenOn = screenOn, locked = locked, secure = secure)
}

/**
 * Which `state` messages to send. The phone reads its [ScreenFacts] on every screen broadcast, after a wake and on a
 * slow timer; only real changes go out. [reset] on every new socket, so the first read after the hello is always sent.
 * Thread-safe; the caller should send what [next] returns before calling it again (same lock) to keep the order.
 */
class ScreenReport {
    private var sent: ScreenFacts? = null

    @Synchronized fun reset() { sent = null }

    /** The message to send for [f], or null when the hub already has it. */
    @Synchronized fun next(f: ScreenFacts): PhoneState? {
        if (f == sent) return null
        sent = f
        return f.message()
    }
}

/**
 * The keep-awake deadline: each wake_req sets it to keepAwakeS after that request (the latest request wins, so it
 * moves later or earlier), and keepAwakeS = 0 releases it at once. [now] is a monotonic clock in ms.
 */
class KeepAwake {
    /** When the screen may sleep again, or null when nothing holds it. */
    var deadline: Long? = null
        private set

    /** A wake_req at [now]. Returns the new deadline (null = released). */
    @Synchronized fun request(now: Long, keepAwakeS: Int): Long? {
        deadline = if (keepAwakeS <= 0) null else now + keepAwakeS.coerceAtMost(Messages.KEEP_AWAKE_MAX_S) * 1000L
        return deadline
    }

    @Synchronized fun holding(now: Long): Boolean = deadline?.let { now < it } ?: false

    /** Called when a timer fires at [now]: true (and released) when the deadline has passed, false when it moved on. */
    @Synchronized fun expire(now: Long): Boolean {
        val d = deadline ?: return true
        if (now < d) return false
        deadline = null
        return true
    }
}

/**
 * What one wake_req does on the phone, decided before anything is touched ([Wake.plan]).
 * [turnOn]: the keep-awake overlay also turns a dark screen on (FLAG_TURN_SCREEN_ON).
 * [startActivity]: start WakeActivity (screen on, unlock prompt asked for).
 * [settle]: wait for [Wake.settle] before answering; false = answer at once with the screen as it is, ok = true.
 */
data class WakePlan(val turnOn: Boolean, val startActivity: Boolean, val settle: Boolean)

/**
 * The unlock prompt WakeActivity asks for ([KeyguardManager.requestDismissKeyguard]). While one request is still
 * pending (the prompt is up, perhaps with digits already typed by the Clicker), it is never asked for again: asking
 * again would bring the prompt up afresh and clear what was typed. Thread-safe; [now] is a monotonic clock in ms.
 */
class UnlockPrompt {
    private var askedAt = -1L

    /** A request was made and has not ended (unlocked, cancelled, error, or the activity gone). */
    @get:Synchronized var pending = false
        private set

    /** Whether to ask now: only on a lock screen, and only when no earlier request is still pending. */
    @Synchronized fun shouldAsk(locked: Boolean): Boolean = locked && !pending

    @Synchronized fun asked(now: Long) { pending = true; askedAt = now }

    @Synchronized fun ended() { pending = false }

    /** For a wake_req that started at [t]: asked for since then, or an earlier request is still up (so ready to type). */
    @Synchronized fun askedSince(t: Long): Boolean = pending || askedAt >= t
}

/** How a wake_req ended (the `wake` answer's fields). */
data class WakeOutcome(val ok: Boolean, val screenOn: Boolean, val locked: Boolean)

/**
 * When to answer a wake_req. Done means: the screen is on, and either the lock screen is gone (no lock, or a swipe
 * lock that was dismissed) or, with a PIN / password, the unlock prompt was asked for and had [PROMPT_SETTLE_MS] to
 * come up and take focus, so the Clicker can type the code next. Gives up after [TIMEOUT_MS] with ok = false.
 */
object Wake {
    const val TIMEOUT_MS = 3_000L
    const val POLL_MS = 100L
    /** The unlock prompt's slide-in, after the request, before the hub may type into it. */
    const val PROMPT_SETTLE_MS = 500L

    /**
     * [wake] false (keep-awake only): nothing but the deadline moves, so a dark screen stays dark, a locked phone stays
     * locked and the answer goes out at once. [wake] true: a dark screen is turned on (overlay flag and WakeActivity);
     * a lit lock screen gets WakeActivity for the unlock prompt, unless a prompt asked for earlier is still up
     * ([promptPending]: starting it again could clear digits already typed into the prompt).
     */
    fun plan(wake: Boolean, before: ScreenFacts, promptPending: Boolean): WakePlan = when {
        !wake -> WakePlan(turnOn = false, startActivity = false, settle = false)
        !before.screenOn -> WakePlan(turnOn = true, startActivity = true, settle = true)
        before.locked -> WakePlan(turnOn = false, startActivity = !promptPending, settle = true)
        else -> WakePlan(turnOn = false, startActivity = false, settle = true)
    }

    /** The answer to a keep-awake-only wake_req: the screen as it is, ok. */
    fun keptAwake(f: ScreenFacts): WakeOutcome = WakeOutcome(ok = true, screenOn = f.screenOn, locked = f.locked)

    fun ready(f: ScreenFacts, promptAsked: Boolean): Boolean = f.screenOn && (!f.locked || (f.secure && promptAsked))

    /**
     * Polls [read] / [promptAsked] every [pollMs] until [ready] or [timeoutMs] after the call. Pure: [now] and
     * kotlinx `delay` make it testable on virtual time.
     */
    suspend fun settle(
        read: () -> ScreenFacts,
        promptAsked: () -> Boolean,
        now: () -> Long,
        timeoutMs: Long = TIMEOUT_MS,
        pollMs: Long = POLL_MS,
    ): WakeOutcome {
        val end = now() + timeoutMs
        while (true) {
            val f = read()
            if (ready(f, promptAsked())) {
                if (!f.locked) return WakeOutcome(ok = true, screenOn = true, locked = false)
                delay(PROMPT_SETTLE_MS)
                val g = read()
                // Typed or dismissed meanwhile: still a success. Screen went off again: not.
                return WakeOutcome(ok = g.screenOn, screenOn = g.screenOn, locked = g.locked)
            }
            if (now() >= end) return WakeOutcome(ok = false, screenOn = f.screenOn, locked = f.locked)
            delay(minOf(pollMs, end - now()).coerceAtLeast(1))
        }
    }
}
