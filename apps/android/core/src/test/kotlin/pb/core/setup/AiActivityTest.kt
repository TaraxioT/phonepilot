package pb.core.setup

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import pb.core.Fixtures

class AiActivityTest {
    private val t0 = 1762880000000L
    private fun run(status: String, step: Int = 4, last: String? = "Tapped \"Mum\"", prompt: String? = "Send the latest photo to Mum", ended: Long? = null) =
        AppActivity(AppActivity.Run("run_1", prompt, status, step, last, t0, ended))

    @Test fun `idle says nothing is happening`() {
        val idle = AiActivity.of(SetupMessages.json.decodeFromString(AppActivity.serializer(), Fixtures.text("AppActivity.idle.json")), t0)
        assertEquals(AiActivity.Kind.IDLE, idle.kind)
        assertEquals("Nothing right now", idle.line)
        assertNull(idle.task); assertNull(idle.clock)
        assertEquals(AiActivity.IDLE, AiActivity.of(null, t0))
    }

    @Test fun `working shows the task, the latest line and the step clock`() {
        val a = AiActivity.of(SetupMessages.json.decodeFromString(AppActivity.serializer(), Fixtures.text("AppActivity.working.json")), t0 + 72_000)
        assertEquals(AiActivity.Kind.WORKING, a.kind)
        assertEquals("Send the latest photo to Mum", a.task)
        assertEquals("Tapped \"Mum\"", a.line)
        assertEquals("Step 04 · 1:12", a.clock)
        assertTrue(a.running)
    }

    @Test fun `every status reads in plain words`() {
        assertEquals("Starting…", AiActivity.of(run("queued"), t0).line)
        assertNull(AiActivity.of(run("queued"), t0).clock)
        assertEquals("Working…", AiActivity.of(run("running", last = null), t0).line)
        AiActivity.of(run("waiting_approval"), t0).let { assertEquals(AiActivity.Kind.NEEDS_YOU, it.kind); assertTrue(it.line.contains("approve")); assertTrue(it.running) }
        AiActivity.of(run("succeeded", last = "Sent the photo to Mum", ended = t0 + 95_000), t0 + 400_000).let {
            assertEquals(AiActivity.Kind.DONE, it.kind); assertEquals("Done: Sent the photo to Mum", it.line)
            assertEquals("Step 04 · 1:35", it.clock) // ended tasks stop the clock at their end
            assertFalse(it.running)
        }
        assertEquals("Stopped: The Clicker is offline", AiActivity.of(run("failed", last = "The Clicker is offline", ended = t0), t0).line)
        assertEquals("Stopped: the task didn't finish", AiActivity.of(run("failed", last = null, ended = t0), t0).line)
        assertEquals(AiActivity.Kind.STOPPED, AiActivity.of(run("cancelled", ended = t0), t0).kind)
    }

    @Test fun `a routine with no prompt, whitespace and long tasks`() {
        assertEquals("A routine", AiActivity.of(run("running", prompt = null), t0).task)
        assertEquals("Open the app", AiActivity.of(run("running", prompt = "  Open\n the   app "), t0).task)
        assertEquals("Typed text", AiActivity.of(run("running", last = "Typed\ttext"), t0).line)
    }

    @Test fun `clock formatting`() {
        assertEquals("00", AiActivity.step(0)); assertEquals("09", AiActivity.step(9)); assertEquals("123", AiActivity.step(123))
        assertEquals("0:00", AiActivity.elapsed(-5_000)); assertEquals("0:05", AiActivity.elapsed(5_400))
        assertEquals("59:59", AiActivity.elapsed(3_599_000)); assertEquals("1:02:09", AiActivity.elapsed(3_729_000))
    }
}
