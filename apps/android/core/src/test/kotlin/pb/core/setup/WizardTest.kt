package pb.core.setup

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WizardTest {
    private val fresh = Facts()
    private val all = Facts(welcomeSeen = true, paired = true, requiredPermissions = true, permissionsReviewed = true,
        boardChosen = true, boardBonded = true, wifiConnected = true, cloudOnline = true, sharing = true, testTapPassed = true)

    @Test fun `a fresh install starts at Welcome and walks every step in order`() {
        assertEquals(Step.WELCOME, Wizard.resume(fresh))
        var f = fresh; var s = Wizard.resume(f); val seen = mutableListOf(s)
        val complete: (Step, Facts) -> Facts = { st, x -> when (st) {
            Step.WELCOME -> x.copy(welcomeSeen = true)
            Step.SERVER -> x.copy(paired = true)
            Step.PERMISSIONS -> x.copy(requiredPermissions = true, permissionsReviewed = true)
            Step.FIND_BOARD -> x.copy(boardChosen = true)
            Step.PAIR -> x.copy(boardBonded = true)
            Step.WIFI -> x.copy(wifiConnected = true)
            Step.CLOUD -> x.copy(cloudOnline = true)
            Step.SHARING -> x.copy(sharing = true)
            Step.TEST_TAP -> x.copy(testTapPassed = true)
            Step.READY -> x
        } }
        while (s != Step.READY) { f = complete(s, f); s = Wizard.next(s, f); seen += s }
        assertEquals(Step.entries.toList(), seen)
    }

    @Test fun `already paired and bonded skips straight past those steps`() {
        val f = Facts(welcomeSeen = true, paired = true, requiredPermissions = true, permissionsReviewed = true, boardBonded = true)
        assertEquals(Step.WIFI, Wizard.resume(f))
        assertEquals(Step.WIFI, Wizard.next(Step.PERMISSIONS, f))
        assertEquals(Step.SERVER, Wizard.next(Step.WELCOME, Facts(welcomeSeen = true)))
        assertEquals(Step.PERMISSIONS, Wizard.next(Step.WELCOME, Facts(welcomeSeen = true, paired = true)))
    }

    @Test fun `resume lands on the first step that came undone`() {
        assertEquals(Step.READY, Wizard.resume(all))
        assertEquals(Step.SHARING, Wizard.resume(all.copy(sharing = false)))       // the phone locked
        assertEquals(Step.SERVER, Wizard.resume(all.copy(paired = false)))         // unpaired from the server
        assertEquals(Step.PERMISSIONS, Wizard.resume(all.copy(requiredPermissions = false)))
        assertEquals(Step.FIND_BOARD, Wizard.resume(all.copy(boardChosen = false, boardBonded = false)))
    }

    @Test fun `next goes back to an earlier step that came undone`() {
        assertEquals(Step.PERMISSIONS, Wizard.next(Step.WIFI, all.copy(requiredPermissions = false, wifiConnected = false)))
    }

    @Test fun `Wi-Fi and cloud only count with a bonded board`() {
        assertFalse(Wizard.isDone(Step.WIFI, Facts(wifiConnected = true)))
        assertFalse(Wizard.isDone(Step.CLOUD, Facts(boardBonded = true, cloudOnline = true)))
        assertTrue(Wizard.isDone(Step.CLOUD, Facts(boardBonded = true, wifiConnected = true, cloudOnline = true)))
    }

    @Test fun `auto steps move on by themselves, manual ones wait`() {
        val f = Facts(welcomeSeen = true, paired = true, requiredPermissions = true, permissionsReviewed = false, boardBonded = true, wifiConnected = true)
        assertEquals(Step.CLOUD, Wizard.auto(Step.WIFI, f.copy(permissionsReviewed = true)))
        assertEquals(Step.WIFI, Wizard.auto(Step.WIFI, f.copy(wifiConnected = false)))
        assertEquals(Step.WELCOME, Wizard.auto(Step.WELCOME, f))
        assertEquals(Step.PERMISSIONS, Wizard.auto(Step.PERMISSIONS, f))
        assertEquals(Step.READY, Wizard.auto(Step.READY, all))
    }

    @Test fun `permissions can continue with only the required ones`() {
        assertFalse(Wizard.canContinue(Step.PERMISSIONS, fresh))
        assertTrue(Wizard.canContinue(Step.PERMISSIONS, Facts(requiredPermissions = true)))
        assertTrue(Wizard.canContinue(Step.WELCOME, fresh))
    }

    @Test fun `back and progress`() {
        assertNull(Wizard.back(Step.WELCOME))
        assertEquals(Step.PAIR, Wizard.back(Step.WIFI))
        assertEquals(0f, Wizard.progress(Step.WELCOME), 0f)
        assertEquals(1f, Wizard.progress(Step.READY), 0f)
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
}
