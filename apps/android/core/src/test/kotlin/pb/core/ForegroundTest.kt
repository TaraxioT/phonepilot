package pb.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import pb.core.WindowFacts.Companion.TYPE_APPLICATION as APP
import pb.core.WindowFacts.Companion.TYPE_INPUT_METHOD as IME
import pb.core.WindowFacts.Companion.TYPE_SYSTEM as SYS

class ForegroundTest {
    private val statusBar = WindowFacts(SYS, false, false, 30, "com.android.systemui")
    private val ime = WindowFacts(IME, false, false, 25, "com.google.android.inputmethod.latin")
    private val whatsapp = WindowFacts(APP, true, true, 10, "com.whatsapp")
    private val behind = WindowFacts(APP, false, false, 5, "com.google.android.youtube")

    @Test fun `the active application window wins over system, keyboard and windows behind`() {
        assertEquals("com.whatsapp", Foreground.pick(listOf(statusBar, ime, behind, whatsapp)))
    }

    @Test fun `falls back to focused, then topmost application window`() {
        assertEquals("com.whatsapp", Foreground.pick(listOf(behind, whatsapp.copy(active = false))))
        assertEquals("com.whatsapp", Foreground.pick(listOf(behind, whatsapp.copy(active = false, focused = false))))
    }

    @Test fun `no application window means unknown`() {
        assertNull(Foreground.pick(listOf(statusBar, ime)))
        assertNull(Foreground.pick(listOf(WindowFacts(APP, true, true, 1, null))))
    }

    @Test fun `node order puts the active app first and the keyboard last`() {
        val ordered = Foreground.order(listOf(ime, statusBar, behind, whatsapp)) { it }
        assertEquals(listOf(whatsapp, behind, statusBar, ime), ordered)
    }
}
