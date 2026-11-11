package pb.core

import org.junit.Assert.assertEquals
import org.junit.Test

class BackoffTest {
    @Test fun doublesFromOneToThirtySeconds() {
        val b = Backoff()
        assertEquals(listOf(1_000L, 2_000L, 4_000L, 8_000L, 16_000L, 30_000L, 30_000L), List(7) { b.next() })
    }

    @Test fun resetsAfterSuccessfulConnect() {
        val b = Backoff()
        repeat(4) { b.next() }
        b.reset()
        assertEquals(1_000L, b.next())
    }
}
