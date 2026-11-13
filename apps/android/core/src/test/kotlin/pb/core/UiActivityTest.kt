package pb.core

import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UiActivityTest {
    private fun TestScope.activity() = UiActivity(now = { testScheduler.currentTime })

    @Test fun idleUiSettlesAfterQuietMsFromTheCall() = runTest {
        val ui = activity()
        advanceTimeBy(10_000) // long idle before the request
        val t0 = testScheduler.currentTime
        assertTrue(ui.awaitQuiet(quietMs = 150, maxSettleMs = 1500))
        assertEquals(150, testScheduler.currentTime - t0) // still gives the UI quietMs to react
    }

    @Test fun eventsPushTheQuietWindowOut() = runTest {
        val ui = activity()
        val t0 = testScheduler.currentTime
        launch { delay(100); ui.record(); delay(100); ui.record() } // events at +100 and +200
        assertTrue(ui.awaitQuiet(quietMs = 150, maxSettleMs = 1500))
        assertEquals(350, testScheduler.currentTime - t0) // 150 ms after the last event
    }

    @Test fun recentEventBeforeTheCallCountsFromTheCall() = runTest {
        val ui = activity()
        ui.record()
        advanceTimeBy(100)
        val t0 = testScheduler.currentTime
        assertTrue(ui.awaitQuiet(quietMs = 150, maxSettleMs = 1500))
        assertEquals(150, testScheduler.currentTime - t0)
    }

    @Test fun constantChangeGivesUpAtMaxSettle() = runTest {
        val ui = activity()
        val ticker = launch { while (true) { ui.record(); delay(50) } } // a video or a clock
        val t0 = testScheduler.currentTime
        assertFalse(ui.awaitQuiet(quietMs = 150, maxSettleMs = 1000))
        assertEquals(1000, testScheduler.currentTime - t0)
        ticker.cancel()
    }

    @Test fun zeroQuietReturnsAtOnceAndZeroMaxReportsUnsettled() = runTest {
        val ui = activity()
        assertTrue(ui.awaitQuiet(quietMs = 0, maxSettleMs = 1500))
        assertEquals(0, testScheduler.currentTime)
        ui.record()
        assertFalse(ui.awaitQuiet(quietMs = 150, maxSettleMs = 0))
        assertEquals(0, testScheduler.currentTime)
    }

    @Test fun doesNotSpinWhileWaiting() = runTest {
        var reads = 0
        val ui = UiActivity(now = { reads++; testScheduler.currentTime })
        launch { repeat(5) { delay(100); ui.record() } }
        assertTrue(ui.awaitQuiet(quietMs = 150, maxSettleMs = 5000))
        assertTrue("clock read $reads times", reads < 30) // one pass per wake-up, not a loop per ms
    }

    @Test fun awaitEventAfterWakesOnTheNextEvent() = runTest {
        val ui = activity()
        val seen = ui.events.value
        val woke = async { ui.awaitEventAfter(seen) }
        runCurrent()
        assertFalse(woke.isCompleted)
        advanceTimeBy(500)
        ui.record()
        runCurrent()
        assertEquals(seen + 1, woke.await())
    }

    @Test fun isQuietLooksBackWithoutWaiting() = runTest {
        val ui = activity()
        assertTrue(ui.isQuiet(150))
        ui.record()
        assertFalse(ui.isQuiet(150))
        advanceTimeBy(150)
        assertTrue(ui.isQuiet(150))
    }
}

class TextMatchTest {
    private fun node(text: String? = null, desc: String? = null) =
        A11yNode(id = "n", text = text, desc = desc, cls = "android.widget.TextView", clickable = false, editable = false, x = 0.0, y = 0.0, w = 0.1, h = 0.1)

    @Test fun matchesTextCaseInsensitivelyWithCollapsedWhitespace() {
        assertTrue(TextMatch.matches(node(text = "  Message\n  sent\t to Bob "), "message SENT"))
        assertTrue(TextMatch.matches(node(text = "Send"), "send"))
        assertTrue(TextMatch.matches(node(text = "Send"), "  Send "))
        assertFalse(TextMatch.matches(node(text = "Sending"), "Sent"))
    }

    @Test fun matchesDescriptionToo() {
        assertTrue(TextMatch.matches(node(desc = "Navigate up"), "navigate"))
        assertTrue(TextMatch.matches(node(text = "42", desc = "Unread messages"), "unread"))
    }

    @Test fun nullTextNeverMatches() {
        assertFalse(TextMatch.matches(node(), "a")) // password fields come with text = null
        assertFalse(TextMatch.matches(node(text = "abc"), "   "))
        assertFalse(TextMatch.any(emptyList(), "a"))
        assertTrue(TextMatch.any(listOf(node(text = "x"), node(text = "Done")), "done"))
    }
}
