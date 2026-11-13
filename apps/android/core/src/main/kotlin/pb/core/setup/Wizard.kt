package pb.core.setup

/** The setup wizard's steps, in order. */
enum class Step(val title: String) {
    WELCOME("Welcome"),
    SERVER("Connect to your server"),
    PERMISSIONS("Permissions"),
    FIND_BOARD("Find your board"),
    PAIR("Pair"),
    WIFI("Wi-Fi"),
    CLOUD("Connect to the cloud"),
    SHARING("Screen sharing"),
    TEST_TAP("Watch this"),
    READY("Ready"),
}

/** What the app knows right now. Anything it can't know yet (no Bluetooth link to the board) is false. */
data class Facts(
    val welcomeSeen: Boolean = false,
    val paired: Boolean = false,
    /** Nearby devices + notifications: the wizard can't continue without them. */
    val requiredPermissions: Boolean = false,
    /** The user pressed Continue on the permissions screen once (optional rows may stay off). */
    val permissionsReviewed: Boolean = false,
    val boardChosen: Boolean = false,
    val boardBonded: Boolean = false,
    val wifiConnected: Boolean = false,
    val cloudOnline: Boolean = false,
    val sharing: Boolean = false,
    val testTapPassed: Boolean = false,
)

/** Pure state machine: which step to show. Resumable, and steps that are already done are skipped. */
object Wizard {
    val steps = Step.entries

    /** Steps that move on by themselves as soon as they're done; the rest wait for the user's Continue. */
    private val AUTO = setOf(Step.SERVER, Step.FIND_BOARD, Step.PAIR, Step.WIFI, Step.CLOUD, Step.SHARING, Step.TEST_TAP)

    fun isDone(step: Step, f: Facts): Boolean = when (step) {
        Step.WELCOME -> f.welcomeSeen
        Step.SERVER -> f.paired
        Step.PERMISSIONS -> f.permissionsReviewed && f.requiredPermissions
        Step.FIND_BOARD -> f.boardChosen || f.boardBonded
        Step.PAIR -> f.boardBonded
        Step.WIFI -> f.boardBonded && f.wifiConnected
        Step.CLOUD -> f.boardBonded && f.wifiConnected && f.cloudOnline
        Step.SHARING -> f.sharing
        Step.TEST_TAP -> f.testTapPassed
        Step.READY -> false
    }

    /** Where to (re)start: the first step that isn't done. */
    fun resume(f: Facts): Step = steps.first { !isDone(it, f) }

    /** After `from`, the next step that isn't done (READY at the end). Earlier steps that came undone come first. */
    fun next(from: Step, f: Facts): Step {
        val undoneEarlier = steps.takeWhile { it != from }.firstOrNull { !isDone(it, f) }
        if (undoneEarlier != null) return undoneEarlier
        return steps.drop(from.ordinal + 1).first { !isDone(it, f) }
    }

    /** Called whenever facts change while `current` is on screen. */
    fun auto(current: Step, f: Facts): Step = if (current in AUTO && isDone(current, f)) next(current, f) else current

    /** Whether Continue is enabled on a manual step. */
    fun canContinue(step: Step, f: Facts): Boolean = when (step) {
        Step.WELCOME -> true
        Step.PERMISSIONS -> f.requiredPermissions
        else -> isDone(step, f)
    }

    /** The step to go back to, or null on the first step. */
    fun back(from: Step): Step? = steps.getOrNull(from.ordinal - 1)

    /** 0..1 for the progress bar. */
    fun progress(step: Step): Float = step.ordinal.toFloat() / (steps.size - 1)
}

/** The "Watch this" step: did the board's tap land on the target? Coordinates normalized to the screen. */
object TapCheck {
    data class Target(val cx: Double, val cy: Double, val radius: Double)

    /** A tap counts if it is within the target's radius plus `slack` (normalized to the screen width). */
    fun hit(t: Target, x: Double, y: Double, aspect: Double, slack: Double = 0.02): Boolean {
        val dx = x - t.cx
        val dy = (y - t.cy) / aspect // y is normalized to height; convert to width units
        return dx * dx + dy * dy <= (t.radius + slack) * (t.radius + slack)
    }
}
