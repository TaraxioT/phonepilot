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

/** A fake screen: [labels] is what the tree shows; [reads] counts tree walks. */
class FakeTree(val activity0: UiActivity, var labels: List<String> = emptyList()) : TreeSource {
    override val activity get() = activity0
    var reads = 0
    var fail = false

    override fun read(): TreeRead {
        reads++
        if (fail) error("service died")
        return TreeRead(1080, 2400, labels.mapIndexed { i, l ->
            A11yNode(id = "n$i", text = l, cls = "android.widget.TextView", clickable = false, editable = false, x = 0.1, y = 0.1, w = 0.2, h = 0.05)
        }, "com.example")
    }

    /** The screen changes: new labels and one accessibility event. */
    fun show(vararg l: String) { labels = l.toList(); activity0.record() }
}

class TreeWaitTest {
    private fun TestScope.setup(vararg labels: String): Pair<FakeTree, TreeWait> {
        val ui = UiActivity(now = { testScheduler.currentTime })
        return FakeTree(ui, labels.toList()) to TreeWait(now = { testScheduler.currentTime })
    }

    @Test fun hitsAtOnceWhenAlreadyShown() = runTest {
        val (tree, wait) = setup("Inbox", "Send")
        val out = wait.await(tree, "send", absent = false, timeoutMs = 10_000)
        assertTrue(out.hit)
        assertEquals(1, tree.reads)
        assertEquals(0, testScheduler.currentTime)
    }

    @Test fun rereadsOnlyAfterEvents() = runTest {
        val (tree, wait) = setup("Loading")
        launch { delay(2_000); tree.show("Loading", "Done") }
        val out = wait.await(tree, "done", absent = false, timeoutMs = 10_000)
        assertTrue(out.hit)
        assertEquals(2, tree.reads) // the first read, then one after the event — nothing in the 2 s between
        assertEquals(2_000, testScheduler.currentTime)
    }

    @Test fun absentWaitsUntilGone() = runTest {
        val (tree, wait) = setup("Sending…")
        launch { delay(700); tree.show("Sent") }
        val out = wait.await(tree, "sending", absent = true, timeoutMs = 10_000)
        assertTrue(out.hit)
        assertEquals(listOf("Sent"), out.read.a11y.map { it.text })
    }

    @Test fun timesOutWithTheLastTree() = runTest {
        val (tree, wait) = setup("A")
        launch { delay(300); tree.show("B") }
        val out = wait.await(tree, "Z", absent = false, timeoutMs = 1_000)
        assertFalse(out.hit)
        assertEquals(listOf("B"), out.read.a11y.map { it.text })
        assertEquals(1_000, testScheduler.currentTime)
        assertEquals(2, tree.reads)
    }

    @Test fun zeroTimeoutChecksOnce() = runTest {
        val (tree, wait) = setup("A")
        assertFalse(wait.await(tree, "B", absent = false, timeoutMs = 0).hit)
        assertTrue(wait.await(tree, "B", absent = true, timeoutMs = 0).hit)
        assertEquals(2, tree.reads)
    }

    @Test fun debouncesEventBurstsToOneWalkPer100ms() = runTest {
        val (tree, wait) = setup("A")
        // 1 s of events every 10 ms (a scrolling list): without debouncing that would be 100 walks.
        launch { repeat(100) { delay(10); tree.activity.record() } }
        val out = wait.await(tree, "Z", absent = false, timeoutMs = 1_000)
        assertFalse(out.hit)
        assertTrue("walks=${tree.reads}", tree.reads in 9..12)
    }

    @Test fun cancellingStopsTheWait() = runTest {
        val (tree, wait) = setup("A")
        val job = async { wait.await(tree, "Z", absent = false, timeoutMs = 60_000) }
        advanceTimeBy(1_000)
        job.cancel()
        runCurrent()
        assertTrue(job.isCancelled)
        tree.show("Z")
        advanceTimeBy(1_000)
        assertEquals(1, tree.reads) // nothing reads the tree after the cancel
    }
}
