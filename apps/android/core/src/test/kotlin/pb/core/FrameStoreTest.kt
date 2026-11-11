package pb.core

import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FrameStoreTest {
    @Test fun returnsImageArrivingDuringSettle() = runTest {
        val store = FrameStore<String>(now = { testScheduler.currentTime })
        store.put("before-action")
        advanceTimeBy(1_000)
        launch { delay(100); store.put("after-action") } // the screen redraws 100 ms into the settle window
        val got = store.latest(settleMs = 300) { img, ts -> img to ts }
        assertEquals("after-action" to 1_100L, got)
        assertEquals(1_300L, testScheduler.currentTime) // waited the full settle time
    }

    @Test fun returnsLatestWhenNoNewImage() = runTest {
        val store = FrameStore<String>(now = { testScheduler.currentTime })
        store.put("a")
        store.put("b")
        advanceTimeBy(5_000)
        assertEquals("b" to 0L, store.latest(settleMs = 300) { img, ts -> img to ts })
    }

    @Test fun nullWhenNothingCaptured() = runTest {
        val store = FrameStore<String>(now = { testScheduler.currentTime })
        assertNull(store.latest(settleMs = 0) { img, _ -> img })
    }

    @Test fun evictsReplacedAndClearedImages() = runTest {
        val evicted = mutableListOf<String>()
        val store = FrameStore<String>(now = { 0L }, onEvict = { evicted += it })
        store.put("a"); store.put("b"); store.clear()
        assertEquals(listOf("a", "b"), evicted)
        assertNull(store.latest(0) { img, _ -> img })
    }
}
