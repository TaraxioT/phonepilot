package pb.core.setup

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AwayReadyTest {
    @Test fun readyWhenScreenOnAndBatteryUnrestricted() {
        val f = AwayReady.Facts(screen = true, batteryUnrestricted = true)
        assertTrue(AwayReady.ready(f))
        assertEquals("Ready to use from anywhere", AwayReady.headline(f))
        assertEquals(listOf("Yes", "Yes"), AwayReady.rows(f).map { it.detail })
    }

    @Test fun withoutTheScreenNeitherWorks() {
        val f = AwayReady.Facts(screen = false, batteryUnrestricted = true)
        assertFalse(AwayReady.ready(f))
        assertEquals("Not ready to leave yet", AwayReady.headline(f))
        assertTrue(AwayReady.rows(f).all { !it.ok && it.detail == "Needs “Let the AI see the screen”" })
    }

    @Test fun limitedBatteryOnlyAffectsRestarts() {
        val (wake, restart) = AwayReady.rows(AwayReady.Facts(screen = true, batteryUnrestricted = false))
        assertTrue(wake.ok)
        assertFalse(restart.ok)
        assertEquals(AwayReady.NEEDS_BATTERY, restart.detail)
    }

    @Test fun wordsAvoidBannedTerms() {
        val all = listOf(AwayReady.TITLE, AwayReady.READY, AwayReady.NOT_READY, AwayReady.CHARGER, AwayReady.WAKE, AwayReady.RESTART,
            AwayReady.NEEDS_SCREEN, AwayReady.NEEDS_BATTERY).joinToString(" ").lowercase()
        for (w in listOf("accessibility", "device", "rig", "board", "hub", "server", "agent", "broadcast")) assertFalse(w, Regex("\\b$w\\b").containsMatchIn(all))
    }
}
