package pb.core.setup

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Step words, shared by the phone's step lists and its reports to the computer (design/system.md "Setup step list"). */
object StepWords {
    fun title(step: SetupStep): String = when (step) {
        SetupStep.LINKED -> "Linked to Phonepilot"
        SetupStep.SCREEN -> "AI can see the screen"
        SetupStep.PERMISSIONS -> "Notifications on"
        SetupStep.CLICKER_FOUND -> "Phonepilot Keyboard found"
        SetupStep.CLICKER_CONNECTED -> "Phonepilot Keyboard connected"
        SetupStep.CLICKER_WIFI -> "Phonepilot Keyboard on Wi-Fi"
        SetupStep.CLICKER_ONLINE -> "Phonepilot Keyboard online"
        SetupStep.TEST_TAP -> "Test tap"
        SetupStep.READY -> "Ready"
    }

    const val NOT_NEEDED = "Not needed"
    const val NO_CLICKER = "No Phonepilot Keyboard nearby. Plug it in and keep it close."
    const val BLUETOOTH_OFF = "Bluetooth is off. Turn it on, then try again."
    const val PAIRING_FAILED = "Bluetooth pairing didn't finish. Try again."
    const val WRONG_CLICKER = "That's a different Phonepilot Keyboard. Keep yours close to this phone and try again."
    const val CANT_REACH = "The Phonepilot Keyboard can't reach Phonepilot. Check the Wi-Fi."
    const val TAP_MISSED = "The test tap didn't land. Try again."
    const val NOT_HERE = "The Phonepilot Keyboard didn't connect to this phone. Keep it close and try again."
    const val BUSY = "A task is using this Phonepilot Keyboard. Stop it or wait for it to finish."
    const val STOPPED = "Stopped on the phone. Start again from Phonepilot."
}

/**
 * The phone's own setup (Add phone, the Android part): linked → screen → permissions. Pure: the current step is always
 * the first that isn't done, so the list ticks itself as facts change and resumes where it left off.
 */
object PhoneSetup {
    val steps = listOf(SetupStep.LINKED, SetupStep.SCREEN, SetupStep.PERMISSIONS)

    data class Facts(
        val linked: Boolean = false,
        /** The AI can see the screen: the accessibility service takes screenshots (Android 11+), or screen sharing runs. */
        val screen: Boolean = false,
        /** Notifications (and Nearby devices, for the Clicker) are allowed. */
        val permissions: Boolean = false,
        /** The user went through the permission prompts and still said no. */
        val permissionsRefused: Boolean = false,
        /** The phone's name on the computer, for "Linked as iQOO". */
        val phoneName: String? = null,
    )

    fun isDone(step: SetupStep, f: Facts): Boolean = when (step) {
        SetupStep.LINKED -> f.linked
        SetupStep.SCREEN -> f.screen
        SetupStep.PERMISSIONS -> f.permissions
        else -> false
    }

    /** The step being worked on, or null when all three are done. */
    fun current(f: Facts): SetupStep? = steps.firstOrNull { !isDone(it, f) }

    fun complete(f: Facts): Boolean = current(f) == null

    /** What the computer should show for each step right now. Steps after the current one aren't reported yet. */
    fun states(f: Facts): Map<SetupStep, SetupProgressRequest> {
        val cur = current(f)
        val out = linkedMapOf<SetupStep, SetupProgressRequest>()
        for (s in steps) {
            when {
                isDone(s, f) -> out[s] = SetupProgressRequest.of(s, StepState.DONE, doneDetail(s, f))
                s == cur -> out[s] = if (s == SetupStep.PERMISSIONS && f.permissionsRefused)
                    SetupProgressRequest.of(s, StepState.FAILED, "Notifications are off. Turn them on in App info.")
                    else SetupProgressRequest.of(s, StepState.ACTIVE, null)
                else -> Unit
            }
        }
        return out
    }

    private fun doneDetail(s: SetupStep, f: Facts): String? = when (s) {
        SetupStep.LINKED -> f.phoneName?.let { "Linked as $it" }
        else -> null
    }
}

/**
 * Sends setup reports (POST /app/setup-progress) one at a time, in order, without blocking the caller. A report that
 * repeats the last one sent for its step is dropped. A failed send is retried once after [retryMs], then given up:
 * the next report for that step brings the computer up to date.
 */
class ProgressReporter(
    scope: CoroutineScope,
    private val send: suspend (SetupProgressRequest) -> Unit,
    private val retryMs: Long = 2_000,
    private val onError: (SetupProgressRequest, Throwable) -> Unit = { _, _ -> },
) {
    private val queue = Channel<SetupProgressRequest>(Channel.UNLIMITED)
    private val last = mutableMapOf<SetupStep, SetupProgressRequest>()

    init {
        scope.launch {
            for (r in queue) {
                val ok = runCatching { send(r) }.onFailure { onError(r, it) }.isSuccess
                if (!ok) { delay(retryMs); runCatching { send(r) }.onFailure { onError(r, it) } }
            }
        }
    }

    /** Queues [r] unless it is the same as the last report for its step. */
    @Synchronized
    fun report(r: SetupProgressRequest) {
        if (last[r.step] == r) return
        last[r.step] = r
        queue.trySend(r)
    }

    fun report(step: SetupStep, state: StepState, detail: String? = null) = report(SetupProgressRequest.of(step, state, detail))

    /** Reports every step of [states] whose report changed. */
    fun reportAll(states: Map<SetupStep, SetupProgressRequest>) = states.values.forEach(::report)

    /** Forget what was sent (after linking to another phone), so everything is reported again. */
    @Synchronized
    fun reset() = last.clear()
}
