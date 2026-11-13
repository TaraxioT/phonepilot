package pb.core

/** One accessibility node as the app sees it (screen pixels). [children] may be fetched lazily. */
interface TreeNode {
    val left: Int
    val top: Int
    val right: Int
    val bottom: Int
    val text: String?
    val desc: String?
    val cls: String
    val clickable: Boolean
    val editable: Boolean
    val visible: Boolean
    val children: List<TreeNode>
    /** State flags; defaults describe a plain, enabled, unchecked node. */
    val checkable: Boolean get() = false
    val checked: Boolean get() = false
    val selected: Boolean get() = false
    /** Input focus (not accessibility focus). */
    val focused: Boolean get() = false
    val enabled: Boolean get() = true
}

data class NormRect(val x: Double, val y: Double, val w: Double, val h: Double)

/** Pixel → normalized [0,1] portrait screen space, origin top-left (the wire coordinate system). */
object Normalize {
    const val MAX_NODES = 400
    const val MAX_TEXT = 300

    /** Clips the rect to the screen and normalizes it. Null if nothing of it is on screen. */
    fun rect(l: Int, t: Int, r: Int, b: Int, screenW: Int, screenH: Int): NormRect? {
        if (screenW <= 0 || screenH <= 0) return null
        val cl = l.coerceIn(0, screenW); val cr = r.coerceIn(0, screenW)
        val ct = t.coerceIn(0, screenH); val cb = b.coerceIn(0, screenH)
        if (cr <= cl || cb <= ct) return null
        return NormRect(cl.toDouble() / screenW, ct.toDouble() / screenH, (cr - cl).toDouble() / screenW, (cb - ct).toDouble() / screenH)
    }

    fun ocrBox(text: String, l: Int, t: Int, r: Int, b: Int, imgW: Int, imgH: Int, conf: Float?): OcrBox? {
        if (text.isBlank()) return null
        val n = rect(l, t, r, b, imgW, imgH) ?: return null
        return OcrBox(text, n.x, n.y, n.w, n.h, (conf ?: 1f).toDouble().coerceIn(0.0, 1.0))
    }

    /**
     * Depth-first, in order, over [roots] (topmost window first). Keeps visible nodes that have text or a
     * description or are clickable/editable/checkable (an unlabeled photo tile's checkbox still shows whether it is
     * picked); skips invisible subtrees; stops at [max] nodes.
     *
     * State flags stay off the wire unless they say something: `checked` only on checkable nodes, `selected`,
     * `focused` and `disabled` only when true.
     */
    fun flatten(roots: List<TreeNode>, screenW: Int, screenH: Int, max: Int = MAX_NODES): List<A11yNode> {
        val out = ArrayList<A11yNode>(minOf(max, 64))
        fun visit(n: TreeNode) {
            if (out.size >= max || !n.visible) return
            val text = n.text?.takeIf { it.isNotBlank() }?.take(MAX_TEXT)
            val desc = n.desc?.takeIf { it.isNotBlank() }?.take(MAX_TEXT)
            if (text != null || desc != null || n.clickable || n.editable || n.checkable) {
                rect(n.left, n.top, n.right, n.bottom, screenW, screenH)?.let { r ->
                    out += A11yNode("n${out.size}", text, desc, n.cls, n.clickable, n.editable, r.x, r.y, r.w, r.h,
                        checked = if (n.checkable) n.checked else null,
                        selected = true.takeIf { n.selected },
                        focused = true.takeIf { n.focused },
                        disabled = true.takeIf { !n.enabled })
                }
            }
            for (c in n.children) { if (out.size >= max) return; visit(c) }
        }
        for (root in roots) { if (out.size >= max) break; visit(root) }
        return out
    }
}
