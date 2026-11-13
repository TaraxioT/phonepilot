package pb.core

/** Window facts from AccessibilityWindowInfo, kept platform-free so the choice can be tested. */
data class WindowFacts(val type: Int, val active: Boolean, val focused: Boolean, val layer: Int, val pkg: String?) {
    companion object {
        // AccessibilityWindowInfo.TYPE_*
        const val TYPE_APPLICATION = 1
        const val TYPE_INPUT_METHOD = 2
        const val TYPE_SYSTEM = 3
        const val TYPE_ACCESSIBILITY_OVERLAY = 4
    }
}

object Foreground {
    /** The app the user is looking at: the active application window, else the focused one, else the topmost. */
    fun pick(windows: List<WindowFacts>): String? {
        val apps = windows.filter { it.type == WindowFacts.TYPE_APPLICATION && !it.pkg.isNullOrBlank() }
        return (apps.firstOrNull { it.active } ?: apps.firstOrNull { it.focused } ?: apps.maxByOrNull { it.layer })?.pkg
    }

    /**
     * Order for the node list (capped at 400): the active app first, then other app windows top-down, then system
     * windows (status bar, navigation), and the keyboard last, so a busy keyboard can't crowd out the app.
     */
    fun <T> order(items: List<T>, facts: (T) -> WindowFacts): List<T> = items.sortedWith(
        compareBy<T>(
            { val f = facts(it); if (f.type == WindowFacts.TYPE_APPLICATION) (if (f.active) 0 else if (f.focused) 1 else 2)
                else if (f.type == WindowFacts.TYPE_INPUT_METHOD) 4 else 3 },
            { -facts(it).layer },
        ),
    )
}
