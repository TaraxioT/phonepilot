package pb.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HubCloseTest {
    @Test fun `moved (4005) reconnects at once with the same token`() {
        assertEquals(HubClose.Next.RECONNECT_NOW, HubClose.onClose(4005))
        assertEquals(4005, HubClose.MOVED)
    }

    @Test fun `removed (4004) stops and says what to do`() {
        assertEquals(HubClose.Next.REMOVED, HubClose.onClose(4004))
        assertEquals("This phone was removed. Scan a new code to link it again.", HubClose.REMOVED_TEXT)
    }

    @Test fun `the hub's own restarts reconnect at once, everything else backs off`() {
        assertEquals(HubClose.Next.RECONNECT_NOW, HubClose.onClose(4002))
        assertEquals(HubClose.Next.RECONNECT_NOW, HubClose.onClose(4003))
        for (code in listOf(1000, 1001, 1006, 1011, 4000, 4001)) assertEquals("$code", HubClose.Next.BACKOFF, HubClose.onClose(code))
    }

    @Test fun `a connection that ends after stop or removal doesn't show as reconnecting`() {
        assertTrue(HubClose.showsReconnecting(stopped = false, removed = false))
        assertFalse(HubClose.showsReconnecting(stopped = true, removed = false))
        assertFalse(HubClose.showsReconnecting(stopped = false, removed = true))
        assertFalse(HubClose.showsReconnecting(stopped = true, removed = true))
    }

    @Test fun `a refused upgrade with 401 or 403 means the phone is gone`() {
        assertEquals(HubClose.Next.REMOVED, HubClose.onRefused(401))
        assertEquals(HubClose.Next.REMOVED, HubClose.onRefused(403))
        for (s in listOf(null, 500, 502, 503, 404)) assertEquals("$s", HubClose.Next.BACKOFF, HubClose.onRefused(s))
        assertFalse(HubClose.REMOVED_TEXT.contains("token"))
    }
}
