package pb.app

import android.accessibilityservice.AccessibilityService
import android.graphics.Rect
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import pb.core.A11yNode
import pb.core.Normalize
import pb.core.TreeNode

/**
 * Read-only accessibility service. It never dispatches gestures or actions; on a frame request it
 * flattens the visible windows' node trees into [A11yNode]s (normalized, at most 400).
 */
class TreeService : AccessibilityService() {
    override fun onServiceConnected() { instance = this }
    override fun onAccessibilityEvent(event: AccessibilityEvent?) {}
    override fun onInterrupt() {}
    override fun onDestroy() { if (instance === this) instance = null; super.onDestroy() }

    fun snapshot(screenW: Int, screenH: Int): List<A11yNode> {
        val roots = runCatching { windows.sortedByDescending { it.layer }.mapNotNull { it.root } }.getOrDefault(emptyList())
            .ifEmpty { listOfNotNull(rootInActiveWindow) }
        return Normalize.flatten(roots.map(::Node), screenW, screenH)
    }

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
        override val children: List<TreeNode>
            get() = (0 until n.childCount).mapNotNull { n.getChild(it) }.map(::Node)
    }

    companion object {
        @Volatile var instance: TreeService? = null
            private set
    }
}
