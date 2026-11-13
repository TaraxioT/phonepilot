package pb.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NormalizeTest {
    private class N(
        override val left: Int, override val top: Int, override val right: Int, override val bottom: Int,
        override val text: String? = null, override val desc: String? = null,
        override val cls: String = "android.widget.TextView",
        override val clickable: Boolean = false, override val editable: Boolean = false,
        override val visible: Boolean = true,
        override val children: List<TreeNode> = emptyList(),
        override val checkable: Boolean = false, override val checked: Boolean = false,
        override val selected: Boolean = false, override val focused: Boolean = false,
        override val enabled: Boolean = true,
    ) : TreeNode

    @Test fun normalizesBoundsToUnitSquare() {
        val r = Normalize.rect(144, 320, 360, 416, 1440, 3200)!!
        assertEquals(0.1, r.x, 1e-9); assertEquals(0.1, r.y, 1e-9)
        assertEquals(0.15, r.w, 1e-9); assertEquals(0.03, r.h, 1e-9)
        // Partly off-screen bounds are clipped to the screen, never outside [0,1].
        val c = Normalize.rect(-100, 3000, 200, 3500, 1440, 3200)!!
        assertEquals(0.0, c.x, 1e-9); assertEquals(200.0 / 1440, c.w, 1e-9)
        assertEquals(3000.0 / 3200, c.y, 1e-9); assertEquals(200.0 / 3200, c.h, 1e-9)
        listOf(c.x, c.y, c.w, c.h, c.x + c.w, c.y + c.h).forEach { assertTrue(it in 0.0..1.0) }
        // Fully off-screen or empty → dropped.
        assertNull(Normalize.rect(1500, 0, 1600, 10, 1440, 3200))
        assertNull(Normalize.rect(10, 10, 10, 50, 1440, 3200))
    }

    @Test fun flattensVisibleMeaningfulNodesInOrder() {
        val root = N(0, 0, 1440, 3200, cls = "android.widget.FrameLayout", children = listOf(
            N(144, 320, 360, 416, text = "Clock", clickable = true),
            N(0, 0, 10, 10, cls = "android.view.View"), // no text, not interactive → skipped
            N(0, 500, 1440, 600, text = "hidden", visible = false),
            N(0, 700, 1440, 800, cls = "android.widget.EditText", editable = true, desc = "Search"),
        ))
        val out = Normalize.flatten(listOf(root), 1440, 3200)
        assertEquals(listOf("Clock", null), out.map { it.text })
        assertEquals(listOf("n0", "n1"), out.map { it.id })
        assertEquals("Search", out[1].desc)
        assertTrue(out[1].editable)
        assertEquals(0.1, out[0].x, 1e-9)
        Messages.validate(FrameResponse(id = "x", ts = 0, w = 1, h = 1, jpegB64 = "", ocr = emptyList(), a11y = out))
    }

    @Test fun mapsStateFlagsOnlyWhenTheySaySomething() {
        val root = N(0, 0, 1440, 3200, cls = "android.widget.FrameLayout", children = listOf(
            N(0, 0, 100, 100, text = "Plain", clickable = true),
            N(0, 100, 100, 200, text = "Wi-Fi", cls = "android.widget.Switch", checkable = true, checked = false),
            N(0, 200, 100, 300, text = "Chats", selected = true, clickable = true),
            N(0, 300, 1440, 400, cls = "android.widget.EditText", editable = true, focused = true),
            N(0, 400, 100, 500, text = "Send", clickable = true, enabled = false),
        ))
        val out = Normalize.flatten(listOf(root), 1440, 3200)
        assertEquals(5, out.size)
        val (plain, wifi, chats, input, send) = out
        assertEquals(listOf<Boolean?>(null, null, null, null), listOf(plain.checked, plain.selected, plain.focused, plain.disabled))
        assertEquals(false, wifi.checked) // checkable → always reported, even unchecked
        assertNull(wifi.selected)
        assertEquals(true, chats.selected); assertNull(chats.checked)
        assertEquals(true, input.focused)
        assertEquals(true, send.disabled)
    }

    @Test fun keepsUnlabeledCheckableTiles() {
        // WhatsApp's gallery: an unlabeled, non-clickable checkbox inside a photo tile is the only sign it is picked.
        val tile = N(0, 0, 480, 480, cls = "android.widget.FrameLayout", children = listOf(
            N(380, 10, 470, 100, cls = "android.widget.CheckBox", checkable = true, checked = true),
            N(0, 0, 10, 10, cls = "android.view.View", selected = true), // selected alone, unlabeled → still skipped
        ))
        val out = Normalize.flatten(listOf(tile), 1440, 3200)
        assertEquals(listOf("android.widget.CheckBox"), out.map { it.cls })
        assertEquals(true, out.single().checked)
        assertNull(out.single().text)
    }

    @Test fun capsAt400Nodes() {
        val kids = List(1000) { i -> N(0, i, 100, i + 3, text = "item $i", clickable = true) }
        val out = Normalize.flatten(listOf(N(0, 0, 1440, 3200, children = kids)), 1440, 3200)
        assertEquals(400, out.size)
        assertEquals("item 0", out.first().text)
        assertEquals("item 399", out.last().text)
    }

    @Test fun truncatesLongText() {
        val out = Normalize.flatten(listOf(N(0, 0, 100, 100, text = "x".repeat(5000))), 1440, 3200)
        assertEquals(Normalize.MAX_TEXT, out.single().text!!.length)
    }

    @Test fun ocrBoxFromPixels() {
        val b = Normalize.ocrBox("Send", 46, 102, 92, 133, 461, 1024, conf = 1.2f)!!
        assertEquals("Send", b.text)
        assertEquals(1.0, b.conf, 1e-9) // clamped
        assertEquals(46.0 / 461, b.x, 1e-9)
    }
}
