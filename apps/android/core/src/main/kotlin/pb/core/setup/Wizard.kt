package pb.core.setup

/**
 * The setup checklist's rows, in order (design/system.md "Checklist"). [human] = what Android makes a person do on
 * that row (null = the row finishes on its own).
 */
enum class Step(val title: String, val human: String?) {
    SERVER("Server", "Scan the code on the website"),
    PERMISSIONS("Permissions", "Allow, then answer Android's dialogs"),
    BOARD("Board", "Accept Android's pairing request"),
    WIFI("Wi-Fi", "Type the Wi-Fi password"),
    CLOUD("Cloud", null),
    SHARING("Screen sharing", "Accept Android's screen-sharing request"),
    TEST_TAP("Test tap", null),
    READY("Ready", null),
}

/** What the app knows right now. Anything it can't know yet (no Bluetooth link to the board) is false. */
data class Facts(
    val paired: Boolean = false,
    /** Nearby devices + notifications: the checklist can't go on without them. */
    val requiredPermissions: Boolean = false,
    /** Battery, background power and screen layout are all on (so there is nothing optional left to ask). */
    val optionalPermissions: Boolean = false,
    /** The one-press permission chain ran to the end once. Optional rows the user declined then don't block. */
    val permissionsAsked: Boolean = false,
    val boardChosen: Boolean = false,
    val boardBonded: Boolean = false,
    /** The server says another phone holds the shared board (it runs in that phone's mode): the board row offers to take it. */
    val boardElsewhere: Boolean = false,
    val wifiConnected: Boolean = false,
    val cloudOnline: Boolean = false,
    val sharing: Boolean = false,
    /**
     * The accessibility service is on and can take screenshots (Android 11+): frames need no screen sharing, so the
     * Screen sharing row disappears.
     */
    val a11yScreenshots: Boolean = false,
    val testTapPassed: Boolean = false,
    val testTapSkipped: Boolean = false,
)

/** How a checklist row looks: ticked, the one being worked on, or still to come. */
enum class RowState { DONE, CURRENT, PENDING }

/**
 * Pure state machine for the self-advancing checklist. There is no Continue: the current row is always the first one
 * that isn't done, so the list ticks itself as facts change, resumes where it left off, and skips rows that are
 * already done.
 */
object Wizard {
    val steps = Step.entries

    fun isDone(step: Step, f: Facts): Boolean = when (step) {
        Step.SERVER -> f.paired
        Step.PERMISSIONS -> f.requiredPermissions && (f.permissionsAsked || f.optionalPermissions)
        Step.BOARD -> boardHere(f)
        Step.WIFI -> boardHere(f) && f.wifiConnected
        Step.CLOUD -> boardHere(f) && f.wifiConnected && f.cloudOnline
        Step.SHARING -> f.sharing || f.a11yScreenshots
        Step.TEST_TAP -> f.testTapPassed || f.testTapSkipped
        Step.READY -> false
    }

    private fun boardHere(f: Facts) = f.boardBonded && !f.boardElsewhere

    /** Whether the row is on the checklist at all: Screen sharing only while screenshots need it. */
    fun shown(step: Step, f: Facts): Boolean = when (step) {
        Step.SHARING -> !f.a11yScreenshots
        else -> true
    }

    /** The checklist's rows (everything shown before READY). */
    fun rows(f: Facts): List<Step> = steps.filter { it != Step.READY && shown(it, f) }

    /** The row being worked on: the first that isn't done (READY once everything is). */
    fun current(f: Facts): Step = steps.first { !isDone(it, f) }

    fun state(step: Step, f: Facts): RowState {
        val cur = current(f)
        return when {
            step == cur -> RowState.CURRENT
            isDone(step, f) -> RowState.DONE
            // A later row can be done already (sharing still on from last time); it stays ticked.
            else -> RowState.PENDING
        }
    }

    /** Whether the row finishes without the user touching the phone. */
    fun automatic(step: Step): Boolean = step.human == null

    /** 0..1: done rows out of the shown rows before READY. */
    fun progress(f: Facts): Float {
        val rows = rows(f)
        return rows.count { isDone(it, f) }.toFloat() / rows.size
    }
}

/**
 * The board row: after scanning for [settleMs], exactly one board found is picked by itself; several make the user
 * choose. A board this phone is already bonded with is picked at once (no dialog will follow).
 */
object BoardPick {
    const val SETTLE_MS = 4_000L

    sealed interface Decision<out T> {
        /** Keep scanning. */
        data object Wait : Decision<Nothing>
        data class Pick<T>(val board: T) : Decision<T>
        /** Show the list. */
        data object Choose : Decision<Nothing>
    }

    fun <T> decide(found: List<T>, bonded: (T) -> Boolean, scannedMs: Long, settleMs: Long = SETTLE_MS): Decision<T> {
        val already = found.filter(bonded)
        return when {
            already.size == 1 -> Decision.Pick(already.single())
            found.size > 1 -> if (scannedMs >= settleMs) Decision.Choose else Decision.Wait
            found.size == 1 && scannedMs >= settleMs -> Decision.Pick(found.single())
            else -> Decision.Wait
        }
    }
}

/** The "Test tap" row: did the board's tap land on the target? Coordinates normalized to the screen. */
object TapCheck {
    data class Target(val cx: Double, val cy: Double, val radius: Double)

    /** A tap counts if it is within the target's radius plus `slack` (normalized to the screen width). */
    fun hit(t: Target, x: Double, y: Double, aspect: Double, slack: Double = 0.02): Boolean {
        val dx = x - t.cx
        val dy = (y - t.cy) / aspect // y is normalized to height; convert to width units
        return dx * dx + dy * dy <= (t.radius + slack) * (t.radius + slack)
    }
}
