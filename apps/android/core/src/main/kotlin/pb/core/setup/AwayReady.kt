package pb.core.setup

/**
 * The home screen's "Leave it at home" card: can this phone be used from far away with nobody there? Pure words for
 * the facts the app can read. No new setup steps: each "no" says what to change.
 */
object AwayReady {
    data class Facts(
        /** "Let the AI see the screen" is on (the accessibility service is connected). */
        val screen: Boolean,
        /** Android doesn't limit PhoneBridge's battery use. */
        val batteryUnrestricted: Boolean,
    )

    data class Row(val title: String, val ok: Boolean, val detail: String)

    const val TITLE = "Leave it at home"
    const val READY = "Ready to use from anywhere"
    const val NOT_READY = "Not ready to leave yet"
    const val CHARGER = "Keep it on its charger, with the Phonepilot Keyboard close by."
    const val WAKE = "Wakes the screen when you use it from the computer"
    const val RESTART = "Comes back by itself after a restart"
    const val YES = "Yes"
    const val NEEDS_SCREEN = "Needs “Let the AI see the screen”"
    const val NEEDS_BATTERY = "Battery use is limited. In App info, set Phonepilot's battery use to Unrestricted."

    fun rows(f: Facts): List<Row> = listOf(
        Row(WAKE, f.screen, if (f.screen) YES else NEEDS_SCREEN),
        when {
            !f.screen -> Row(RESTART, false, NEEDS_SCREEN)
            !f.batteryUnrestricted -> Row(RESTART, false, NEEDS_BATTERY)
            else -> Row(RESTART, true, YES)
        },
    )

    fun ready(f: Facts): Boolean = rows(f).all { it.ok }

    fun headline(f: Facts): String = if (ready(f)) READY else NOT_READY
}
