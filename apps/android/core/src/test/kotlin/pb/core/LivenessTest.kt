package pb.core

import org.junit.Assert.assertEquals
import org.junit.Test
import pb.core.Liveness.Action

class LivenessTest {
    @Test fun `pings after the interval and stays quiet while the hub answers`() {
        val l = Liveness(10_000, 8_000)
        l.opened(0)
        assertEquals(Action.NONE, l.tick(9_999))
        assertEquals(Action.PING, l.tick(10_000))
        assertEquals(Action.NONE, l.tick(11_000))      // waiting for the pong, no second ping
        l.heard(11_500)                                 // pong
        assertEquals(Action.NONE, l.tick(21_000))
        assertEquals(Action.PING, l.tick(21_500))
    }

    @Test fun `no answer within the timeout means dead`() {
        val l = Liveness(10_000, 8_000)
        l.opened(0)
        assertEquals(Action.PING, l.tick(10_000))
        assertEquals(Action.NONE, l.tick(17_999))
        assertEquals(Action.DEAD, l.tick(18_000))
        assertEquals(Action.DEAD, l.tick(19_000))       // stays dead until the socket is replaced
    }

    @Test fun `any inbound message counts as alive and delays the next ping`() {
        val l = Liveness(10_000, 8_000)
        l.opened(0)
        l.heard(9_000)                                  // a frame request
        assertEquals(Action.NONE, l.tick(18_999))
        assertEquals(Action.PING, l.tick(19_000))
    }

    @Test fun `a new socket starts fresh`() {
        val l = Liveness(10_000, 8_000)
        l.opened(0)
        l.tick(10_000)
        l.opened(30_000)                                // reconnected
        assertEquals(Action.NONE, l.tick(35_000))
        assertEquals(Action.PING, l.tick(40_000))
    }

    @Test fun `worst case a dead socket is noticed within interval plus timeout`() {
        val l = Liveness(10_000, 8_000)
        l.opened(0)
        var t = 0L; var dead = -1L
        while (t <= 30_000 && dead < 0) { if (l.tick(t) == Action.DEAD) dead = t; t += 1_000 }
        assertEquals(18_000L, dead)
    }
}
