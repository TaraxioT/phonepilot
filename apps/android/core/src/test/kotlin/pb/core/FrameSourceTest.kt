package pb.core

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FrameSourceTest {
    @Test fun `Android 11+ with the accessibility service on screenshots without sharing`() {
        assertEquals(FrameSource.accessibility, FrameSources.pick(sdk = 30, a11yServiceOn = true, projecting = false))
        // Even while a projection still runs, the accessibility screenshot wins.
        assertEquals(FrameSource.accessibility, FrameSources.pick(sdk = 35, a11yServiceOn = true, projecting = true))
    }

    @Test fun `MediaProjection only on Android 10 or with the service off`() {
        assertEquals(FrameSource.projection, FrameSources.pick(sdk = 29, a11yServiceOn = true, projecting = true))
        assertEquals(FrameSource.projection, FrameSources.pick(sdk = 34, a11yServiceOn = false, projecting = true))
        assertNull(FrameSources.pick(sdk = 29, a11yServiceOn = true, projecting = false))
        assertNull(FrameSources.pick(sdk = 34, a11yServiceOn = false, projecting = false))
    }

    @Test fun `the phone service runs once paired with any source`() {
        assertTrue(FrameSources.shouldRun(paired = true, sdk = 33, a11yServiceOn = true, projecting = false))
        assertFalse(FrameSources.shouldRun(paired = false, sdk = 33, a11yServiceOn = true, projecting = false))
        assertFalse(FrameSources.shouldRun(paired = true, sdk = 29, a11yServiceOn = true, projecting = false))
        assertTrue(FrameSources.shouldRun(paired = true, sdk = 29, a11yServiceOn = false, projecting = true))
    }

    @Test fun `the floor is 1 s on Android 11 to 13 and 333 ms from 14`() {
        assertEquals(1000L, FrameSources.screenshotFloorMs(30))
        assertEquals(1000L, FrameSources.screenshotFloorMs(33))
        assertEquals(333L, FrameSources.screenshotFloorMs(34))
    }

    @Test fun `the first shot goes at once, the next waits out the floor`() = runTest {
        val pacer = ShotPacer(333, now = { testScheduler.currentTime })
        val at = mutableListOf<Long>()
        repeat(3) { pacer.take { at += testScheduler.currentTime; Shot.Ok(Unit) } }
        assertEquals(listOf(0L, 353L, 706L), at)
    }

    @Test fun `no wait when the last shot is old enough`() = runTest {
        val pacer = ShotPacer(333, now = { testScheduler.currentTime })
        pacer.take { Shot.Ok(1) }
        testScheduler.advanceTimeBy(5_000)
        val t0 = testScheduler.currentTime
        pacer.take { Shot.Ok(2) }
        assertEquals(t0, testScheduler.currentTime)
        assertEquals(0L, pacer.waitMs(testScheduler.currentTime + 1_000))
    }

    @Test fun `too soon waits the strict floor, retries once, and keeps the strict floor`() = runTest {
        val pacer = ShotPacer(333, now = { testScheduler.currentTime })
        pacer.take { Shot.Ok(0) }                                     // accepted at 0
        val at = mutableListOf<Long>()
        val r = pacer.take { at += testScheduler.currentTime; if (at.size == 1) Shot.TooSoon else Shot.Ok(1) }
        assertEquals(Shot.Ok(1), r)
        assertEquals(listOf(353L, 1020L), at)                        // retry 1 s (+margin) after the accepted call
        assertEquals(1000L, pacer.floorMs)
        assertEquals(1020L, pacer.waitMs(1020L))                      // the next one now waits the full second
    }

    @Test fun `a second too soon is returned, not retried forever`() = runTest {
        val pacer = ShotPacer(333, now = { testScheduler.currentTime })
        var calls = 0
        val r = pacer.take<Unit> { calls++; Shot.TooSoon }
        assertEquals(Shot.TooSoon, r)
        assertEquals(2, calls)
    }

    @Test fun `other failures still count as a stamped call`() = runTest {
        val pacer = ShotPacer(333, now = { testScheduler.currentTime })
        assertEquals(Shot.Failed(1), pacer.take<Unit> { Shot.Failed(1) })
        assertEquals(353L, pacer.waitMs(0))
    }
}
