package pb.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BlankTest {
    private fun rgb(r: Int, g: Int, b: Int) = (0xFF shl 24) or (r shl 16) or (g shl 8) or b
    private fun fill(n: Int, c: Int) = IntArray(n) { c }

    @Test fun `pure black is blank`() {
        val s = Blank.stats(fill(4096, rgb(0, 0, 0)))
        assertEquals(0.0, s.meanLuma, 1e-9); assertTrue(Blank.isBlank(s))
    }

    @Test fun `near-black noise (what the incident frames measured, mean 0_004) is blank`() {
        val px = IntArray(4096) { if (it % 7 == 0) rgb(3, 3, 3) else rgb(1, 1, 1) }
        assertTrue(Blank.isBlank(Blank.stats(px)))
    }

    @Test fun `a dark-mode screen with some white text is not blank`() {
        // 3% white text on #121212: mean ~0.035, variance ~0.027
        val px = IntArray(4096) { if (it % 33 == 0) rgb(255, 255, 255) else rgb(18, 18, 18) }
        val s = Blank.stats(px)
        assertFalse(Blank.isBlank(s))
    }

    @Test fun `a flat dark-grey screen is not blank (too bright)`() {
        assertFalse(Blank.isBlank(Blank.stats(fill(4096, rgb(30, 30, 30)))))
    }

    @Test fun `an empty sample is not blank`() = assertFalse(Blank.isBlank(Blank.stats(IntArray(0))))

    @Test fun `hidden needs black pixels plus another app's layout`() {
        val black = Blank.stats(fill(1024, rgb(0, 0, 0)))
        val normal = Blank.stats(IntArray(1024) { if (it % 2 == 0) rgb(255, 255, 255) else rgb(0, 0, 0) })
        assertTrue(Blank.hidden(black, a11yNodes = 37, fg = "com.whatsapp", self = "pb.self"))
        assertFalse(Blank.hidden(black, a11yNodes = 0, fg = "com.whatsapp", self = "pb.self"))        // genuinely nothing there
        assertFalse(Blank.hidden(black, a11yNodes = 12, fg = "pb.self", self = "pb.self"))            // our own app
        assertFalse(Blank.hidden(black, a11yNodes = 12, fg = null, self = "pb.self"))
        assertFalse(Blank.hidden(normal, a11yNodes = 37, fg = "com.whatsapp", self = "pb.self"))
    }

    @Test fun `luminance weights follow Rec 709`() {
        assertEquals(0.7152, Blank.stats(intArrayOf(rgb(0, 255, 0))).meanLuma, 1e-9)
        assertEquals(0.2126, Blank.stats(intArrayOf(rgb(255, 0, 0))).meanLuma, 1e-9)
    }
}
