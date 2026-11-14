package pb.core.setup

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WizardTest {
    private val fresh = Facts()
    private val all = Facts(paired = true, requiredPermissions = true, optionalPermissions = true, permissionsAsked = true,
        boardChosen = true, boardBonded = true, wifiConnected = true, cloudOnline = true, sharing = true, testTapPassed = true)

    /** What finishing each row changes, as the app would observe it. */
    private fun complete(st: Step, x: Facts): Facts = when (st) {
        Step.SERVER -> x.copy(paired = true)
        Step.PERMISSIONS -> x.copy(requiredPermissions = true, permissionsAsked = true)
        Step.BOARD -> x.copy(boardChosen = true, boardBonded = true)
        Step.WIFI -> x.copy(wifiConnected = true)
        Step.CLOUD -> x.copy(cloudOnline = true)
        Step.SHARING -> x.copy(sharing = true)
        Step.TEST_TAP -> x.copy(testTapPassed = true)
        Step.READY -> x
    }

    @Test fun `there is no Welcome row and a fresh install starts at Server`() {
        assertEquals(Step.SERVER, Step.entries.first())
        assertEquals(Step.SERVER, Wizard.current(fresh))
    }

    @Test fun `the checklist advances by itself as each fact comes true, visiting every row in order`() {
        var f = fresh
        val seen = mutableListOf(Wizard.current(f))
        while (Wizard.current(f) != Step.READY) {
            f = complete(Wizard.current(f), f)
            seen += Wizard.current(f)
        }
        assertEquals(Step.entries.toList(), seen)
    }

    @Test fun `rows tick, the current one is marked, later ones wait`() {
        val f = Facts(paired = true, requiredPermissions = true, permissionsAsked = true)
        assertEquals(RowState.DONE, Wizard.state(Step.SERVER, f))
        assertEquals(RowState.DONE, Wizard.state(Step.PERMISSIONS, f))
        assertEquals(RowState.CURRENT, Wizard.state(Step.BOARD, f))
        assertEquals(RowState.PENDING, Wizard.state(Step.WIFI, f))
        assertEquals(RowState.PENDING, Wizard.state(Step.READY, f))
        // A later row that is already done stays ticked while an earlier one is worked on.
        assertEquals(RowState.DONE, Wizard.state(Step.SHARING, f.copy(sharing = true)))
    }

    @Test fun `already-done rows are skipped silently`() {
        // Re-pairing a phone whose board is bonded, on Wi-Fi and online: straight to screen sharing.
        val f = Facts(paired = true, requiredPermissions = true, optionalPermissions = true, boardChosen = true, boardBonded = true,
            wifiConnected = true, cloudOnline = true)
        assertEquals(Step.SHARING, Wizard.current(f))
        // The board already reports Wi-Fi: the Wi-Fi row never asks for a password.
        assertEquals(Step.CLOUD, Wizard.current(f.copy(cloudOnline = false)))
    }

    @Test fun `permissions need the required ones plus one run of the chain, unless nothing optional is left`() {
        assertFalse(Wizard.isDone(Step.PERMISSIONS, Facts(requiredPermissions = true)))
        assertFalse(Wizard.isDone(Step.PERMISSIONS, Facts(permissionsAsked = true)))            // declined a required one
        assertTrue(Wizard.isDone(Step.PERMISSIONS, Facts(requiredPermissions = true, permissionsAsked = true)))
        // Optional rows the user declined don't block once the chain ran.
        assertTrue(Wizard.isDone(Step.PERMISSIONS, Facts(requiredPermissions = true, permissionsAsked = true, optionalPermissions = false)))
        // Everything already allowed (e.g. a reinstall with the same grants): skipped without a press.
        assertTrue(Wizard.isDone(Step.PERMISSIONS, Facts(requiredPermissions = true, optionalPermissions = true)))
    }

    @Test fun `resume lands on the first row that came undone`() {
        assertEquals(Step.READY, Wizard.current(all))
        assertEquals(Step.SHARING, Wizard.current(all.copy(sharing = false)))          // the phone locked
        assertEquals(Step.SERVER, Wizard.current(all.copy(paired = false)))            // unpaired from the server
        assertEquals(Step.PERMISSIONS, Wizard.current(all.copy(requiredPermissions = false)))
        assertEquals(Step.BOARD, Wizard.current(all.copy(boardChosen = true, boardBonded = false)))
        // An earlier row coming undone takes over from a later current one.
        assertEquals(Step.PERMISSIONS, Wizard.current(all.copy(requiredPermissions = false, wifiConnected = false)))
    }

    @Test fun `Wi-Fi and cloud only count with a bonded board`() {
        assertFalse(Wizard.isDone(Step.WIFI, Facts(wifiConnected = true)))
        assertFalse(Wizard.isDone(Step.CLOUD, Facts(boardBonded = true, cloudOnline = true)))
        assertTrue(Wizard.isDone(Step.CLOUD, Facts(boardBonded = true, wifiConnected = true, cloudOnline = true)))
        // Choosing a board isn't enough: the row waits for the bond.
        assertFalse(Wizard.isDone(Step.BOARD, Facts(boardChosen = true)))
    }

    @Test fun `a skipped test tap finishes the row`() {
        val f = all.copy(testTapPassed = false)
        assertEquals(Step.TEST_TAP, Wizard.current(f))
        assertEquals(Step.READY, Wizard.current(f.copy(testTapSkipped = true)))
    }

    @Test fun `only cloud, test tap and ready are fully automatic`() {
        assertEquals(setOf(Step.CLOUD, Step.TEST_TAP, Step.READY), Step.entries.filter { Wizard.automatic(it) }.toSet())
    }

    @Test fun `progress counts done rows`() {
        assertEquals(0f, Wizard.progress(fresh), 0f)
        assertEquals(1f, Wizard.progress(all), 0f)
        assertEquals(1f / 7, Wizard.progress(Facts(paired = true)), 1e-6f)
    }

    @Test fun `one board is picked by itself after the scan settles, several make the user choose`() {
        data class B(val id: String, val bonded: Boolean = false)
        val one = listOf(B("a"))
        assertEquals(BoardPick.Decision.Wait, BoardPick.decide(emptyList<B>(), { it.bonded }, 10_000))
        assertEquals(BoardPick.Decision.Wait, BoardPick.decide(one, { it.bonded }, 1_000))      // a second may still show up
        assertEquals(BoardPick.Decision.Pick(B("a")), BoardPick.decide(one, { it.bonded }, 4_000))
        val two = listOf(B("a"), B("b"))
        assertEquals(BoardPick.Decision.Wait, BoardPick.decide(two, { it.bonded }, 1_000))
        assertEquals(BoardPick.Decision.Choose, BoardPick.decide(two, { it.bonded }, 4_000))
        // Already bonded with exactly one of them: that one, at once.
        assertEquals(BoardPick.Decision.Pick(B("b", true)), BoardPick.decide(listOf(B("a"), B("b", true)), { it.bonded }, 0))
    }

    @Test fun `Wi-Fi preselects the phone's own network, else the strongest`() {
        val list = listOf(WifiNetwork("Cafe", -40, true), WifiNetwork("Home", -70, true), WifiNetwork("Home", -60, true))
        assertEquals(WifiNetwork("Home", -60, true), WifiList.preselect(list, "\"Home\""))
        assertEquals("Cafe", WifiList.preselect(list, "<unknown ssid>")?.ssid)   // Android hid it (no location permission)
        assertEquals("Cafe", WifiList.preselect(list, "Elsewhere")?.ssid)       // the board can't see the phone's network
        assertNull(WifiList.preselect(emptyList(), "Home"))
        assertNull(WifiList.phoneSsid("\"\""))
        assertEquals("My \"Net\"", WifiList.phoneSsid("\"My \"Net\"\""))
    }

    @Test fun `tap check accounts for the screen's aspect ratio`() {
        val t = TapCheck.Target(0.5, 0.5, 0.1)          // radius = 10% of the width
        val aspect = 1440.0 / 3200.0
        assertTrue(TapCheck.hit(t, 0.5, 0.5, aspect))
        assertTrue(TapCheck.hit(t, 0.59, 0.5, aspect))
        assertTrue(TapCheck.hit(t, 0.5, 0.5 + 0.1 * aspect, aspect)) // 10% of the width, expressed in height units
        assertFalse(TapCheck.hit(t, 0.5, 0.6, aspect))                 // 10% of the height is ~22% of the width
        assertFalse(TapCheck.hit(t, 0.75, 0.5, aspect))
    }

    @Test fun `with accessibility screenshots the Screen sharing row disappears and counts as done`() {
        val f = Facts(paired = true, requiredPermissions = true, optionalPermissions = true, boardChosen = true, boardBonded = true,
            wifiConnected = true, cloudOnline = true, a11yScreenshots = true)
        assertFalse(Wizard.shown(Step.SHARING, f))
        assertFalse(Step.SHARING in Wizard.rows(f))
        assertEquals(Step.TEST_TAP, Wizard.current(f))                // straight past sharing
        assertEquals(6, Wizard.rows(f).size)
        assertEquals(5f / 6, Wizard.progress(f), 1e-6f)
        // The service turned off again: the row comes back and is the current one.
        val off = f.copy(a11yScreenshots = false)
        assertTrue(Wizard.shown(Step.SHARING, off))
        assertEquals(Step.SHARING, Wizard.current(off))
        assertEquals(7, Wizard.rows(off).size)
    }

    @Test fun `a board held by another phone puts the checklist back on the board row`() {
        val elsewhere = all.copy(boardElsewhere = true)
        assertEquals(Step.BOARD, Wizard.current(elsewhere))
        assertFalse(Wizard.isDone(Step.WIFI, elsewhere)); assertFalse(Wizard.isDone(Step.CLOUD, elsewhere))
        assertEquals(Step.READY, Wizard.current(elsewhere.copy(boardElsewhere = false)))
    }
}
