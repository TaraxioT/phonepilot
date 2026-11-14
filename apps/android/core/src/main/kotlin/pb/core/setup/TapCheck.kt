package pb.core.setup

/** The test tap: did the Clicker's tap land on the target? Coordinates normalised to the screen. */
object TapCheck {
    data class Target(val cx: Double, val cy: Double, val radius: Double)

    /** A tap counts if it is within the target's radius plus `slack` (normalised to the screen width). */
    fun hit(t: Target, x: Double, y: Double, aspect: Double, slack: Double = 0.02): Boolean {
        val dx = x - t.cx
        val dy = (y - t.cy) / aspect // y is normalised to height; convert to width units
        return dx * dx + dy * dy <= (t.radius + slack) * (t.radius + slack)
    }

    /** Whether a touch came from a Clicker (its input device name), not a finger. */
    fun fromClicker(deviceName: String?): Boolean = FoundClicker.isClickerName(deviceName) ||
        deviceName?.trim()?.let { it.startsWith("Clicker", ignoreCase = true) || it.startsWith("PhoneBridge", ignoreCase = true) } == true
}
