package pb.core.setup

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class PhoneSetupTest {
    private fun r(step: SetupStep, state: StepState, detail: String? = null) = SetupProgressRequest(step, state, detail)

    @Test fun `the current step is the first that isn't done`() {
        assertEquals(SetupStep.LINKED, PhoneSetup.current(PhoneSetup.Facts()))
        assertEquals(SetupStep.SCREEN, PhoneSetup.current(PhoneSetup.Facts(linked = true)))
        assertEquals(SetupStep.PERMISSIONS, PhoneSetup.current(PhoneSetup.Facts(linked = true, screen = true)))
        assertNull(PhoneSetup.current(PhoneSetup.Facts(linked = true, screen = true, permissions = true)))
        // Permissions granted earlier: the list resumes on the screen step and the later one is already ticked.
        assertEquals(SetupStep.SCREEN, PhoneSetup.current(PhoneSetup.Facts(linked = true, permissions = true)))
        assertTrue(PhoneSetup.complete(PhoneSetup.Facts(linked = true, screen = true, permissions = true)))
    }

    @Test fun `states report done steps, the current one as active, and nothing after it`() {
        assertEquals(mapOf(SetupStep.LINKED to r(SetupStep.LINKED, StepState.DONE, "Linked as iQOO"), SetupStep.SCREEN to r(SetupStep.SCREEN, StepState.ACTIVE)),
            PhoneSetup.states(PhoneSetup.Facts(linked = true, phoneName = "iQOO")))
        assertEquals(r(SetupStep.LINKED, StepState.DONE), PhoneSetup.states(PhoneSetup.Facts(linked = true))[SetupStep.LINKED])
        val refused = PhoneSetup.states(PhoneSetup.Facts(linked = true, screen = true, permissionsRefused = true))
        assertEquals(StepState.FAILED, refused[SetupStep.PERMISSIONS]!!.state)
        assertTrue(refused[SetupStep.PERMISSIONS]!!.detail!!.contains("App info"))
    }

    @Test fun `the reporting sequence for a whole phone setup`() = runTest {
        val sent = mutableListOf<SetupProgressRequest>()
        val rep = ProgressReporter(backgroundScope, { sent += it })
        var f = PhoneSetup.Facts(linked = true, phoneName = "iQOO")
        rep.reportAll(PhoneSetup.states(f))
        rep.reportAll(PhoneSetup.states(f)) // nothing changed: nothing sent again
        f = f.copy(screen = true); rep.reportAll(PhoneSetup.states(f))
        f = f.copy(permissionsRefused = true); rep.reportAll(PhoneSetup.states(f))
        f = f.copy(permissions = true, permissionsRefused = false); rep.reportAll(PhoneSetup.states(f))
        settle()
        assertEquals(listOf(
            r(SetupStep.LINKED, StepState.DONE, "Linked as iQOO"),
            r(SetupStep.SCREEN, StepState.ACTIVE),
            r(SetupStep.SCREEN, StepState.DONE),
            r(SetupStep.PERMISSIONS, StepState.ACTIVE),
            r(SetupStep.PERMISSIONS, StepState.FAILED, "Notifications are off. Turn them on in App info."),
            r(SetupStep.PERMISSIONS, StepState.DONE),
        ), sent)
    }

    @Test fun `a failed send is retried once, in order, and reset reports everything again`() = runTest {
        val sent = mutableListOf<SetupProgressRequest>()
        var fail = 1
        val errors = mutableListOf<SetupProgressRequest>()
        val rep = ProgressReporter(backgroundScope, { if (fail-- > 0) error("offline") else sent += it }, retryMs = 2_000, onError = { req, _ -> errors += req })
        rep.report(SetupStep.LINKED, StepState.DONE)
        rep.report(SetupStep.SCREEN, StepState.ACTIVE)
        advanceTimeBy(1_000)
        assertTrue(sent.isEmpty())
        settle()
        assertEquals(listOf(r(SetupStep.LINKED, StepState.DONE), r(SetupStep.SCREEN, StepState.ACTIVE)), sent)
        assertEquals(listOf(r(SetupStep.LINKED, StepState.DONE)), errors)
        rep.report(SetupStep.LINKED, StepState.DONE); settle()
        assertEquals(2, sent.size)
        rep.reset(); rep.report(SetupStep.LINKED, StepState.DONE); settle()
        assertEquals(3, sent.size)
    }

    @Test fun `step titles use the product words`() {
        val words = SetupStep.entries.map(StepWords::title)
        assertEquals("Linked to Phonepilot", words.first()); assertEquals("Ready", words.last())
        val banned = Regex("(?i)\\b(rig|board|bridge|hub|runner|token|device)\\b")
        val all = words + listOf(StepWords.NO_CLICKER, StepWords.BLUETOOTH_OFF, StepWords.PAIRING_FAILED, StepWords.WRONG_CLICKER,
            StepWords.CANT_REACH, StepWords.TAP_MISSED, StepWords.NOT_HERE, StepWords.BUSY, StepWords.STOPPED)
        all.forEach { assertFalse(it, banned.containsMatchIn(it)) }
    }

    /**
     * Runs everything due in the next 10 virtual minutes, background work included (advanceUntilIdle stops once only
     * background tasks are left, and the flow and the reporter run in backgroundScope).
     */
    private fun TestScope.settle() { advanceTimeBy(600_000); runCurrent() }
}
