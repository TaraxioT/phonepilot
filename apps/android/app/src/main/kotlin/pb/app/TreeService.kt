package pb.app

import android.accessibilityservice.AccessibilityService
import android.graphics.Rect
import android.os.SystemClock
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import pb.core.Foreground
import pb.core.WindowFacts
import pb.core.A11yNode
import pb.core.Normalize
import pb.core.TreeNode
import pb.core.UiActivity

/**
 * Read-only accessibility service. It never dispatches gestures or actions; on a frame, tree or wait request it
 * flattens the visible windows' node trees into [A11yNode]s (normalized, at most 400).
 *
 * Every UI event (window state/content changes, scrolls, window changes) is only timestamped in [activity]: O(1),
 * no tree walk. Frames and tree reads settle on it, and phone-side waits wake on it.
 */
class TreeService : AccessibilityService() {
    override fun onServiceConnected() { instance = this; activity.record() }
    override fun onAccessibilityEvent(event: AccessibilityEvent?) { if (event != null) activity.record() }
    override fun onInterrupt() {}
    override fun onDestroy() { if (instance === this) instance = null; super.onDestroy() }

    data class Snapshot(val nodes: List<A11yNode>, val fg: String?)

    /** The active app's nodes first (then other apps, system bars, keyboard last), capped at 400; and the foreground package. */
    fun snapshot(screenW: Int, screenH: Int): Snapshot {
        val wins = runCatching { windows.toList() }.getOrDefault(emptyList())
        val facts = wins.associateWith(::facts)
        val ordered = Foreground.order(wins) { facts.getValue(it) }
        val roots = ordered.mapNotNull { it.root }.ifEmpty { listOfNotNull(rootInActiveWindow) }
        val fg = Foreground.pick(facts.values.toList()) ?: rootInActiveWindow?.packageName?.toString()
        return Snapshot(Normalize.flatten(roots.map(::Node), screenW, screenH), fg)
    }

    /** Just the foreground package (cheap: no tree walk). */
    fun foreground(): String? = runCatching { Foreground.pick(windows.map(::facts)) }.getOrNull()
        ?: rootInActiveWindow?.packageName?.toString()

    private fun facts(w: AccessibilityWindowInfo) = WindowFacts(
        type = w.type, active = w.isActive, focused = w.isFocused, layer = w.layer,
        pkg = runCatching { w.root?.packageName?.toString() }.getOrNull(),
    )

    private class Node(private val n: AccessibilityNodeInfo) : TreeNode {
        private val r = Rect().also { n.getBoundsInScreen(it) }
        override val left get() = r.left
        override val top get() = r.top
        override val right get() = r.right
        override val bottom get() = r.bottom
        // Password fields report their text as dots; never read them beyond what the screen shows.
        override val text: String? get() = if (n.isPassword) null else n.text?.toString()
        override val desc: String? get() = n.contentDescription?.toString()
        override val cls: String get() = n.className?.toString() ?: "android.view.View"
        override val clickable get() = n.isClickable
        override val editable get() = n.isEditable
        override val visible get() = n.isVisibleToUser
        override val checkable get() = n.isCheckable
        @Suppress("DEPRECATION") // getChecked() (tri-state) is API 36+; isChecked still answers on every version
        override val checked get() = n.isChecked
        override val selected get() = n.isSelected
        override val focused get() = n.isFocused // input focus, not accessibility focus
        override val enabled get() = n.isEnabled
        override val children: List<TreeNode>
            get() = (0 until n.childCount).mapNotNull { n.getChild(it) }.map(::Node)
    }

    companion object {
        @Volatile var instance: TreeService? = null
            private set

        /** UI activity across service restarts: when the UI last changed, and a signal to wait for the next change. */
        val activity = UiActivity(SystemClock::elapsedRealtime)
    }
}
