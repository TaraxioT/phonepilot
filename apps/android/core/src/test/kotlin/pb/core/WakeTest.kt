package pb.core

import kotlinx.coroutines.async
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WakeTest {
    private val off = ScreenFacts(screenOn = false, locked = true, secure = true)
    private val lockScreen = ScreenFacts(screenOn = true, locked = true, secure = true)
    private val unlocked = ScreenFacts(screenOn = true, locked = false, secure = true)

    // ---- ScreenReport: what changed → what to send ----

    @Test fun sendsFirstReadThenOnlyChanges() {
        val r = ScreenReport()
        assertEquals(PhoneState(screenOn = false, locked = true, secure = true), r.next(off))
        assertNull(r.next(off))
        assertNull(r.next(off.copy()))
        assertEquals(PhoneState(screenOn = true, locked = true, secure = true), r.next(lockScreen))
        assertEquals(PhoneState(screenOn = true, locked = false, secure = true), r.next(unlocked))
        assertNull(r.next(unlocked))
        // A PIN set or removed is a change too.
        assertEquals(PhoneState(screenOn = true, locked = false, secure = false), r.next(unlocked.copy(secure = false)))
    }

    @Test fun resendsAfterReconnect() {
        val r = ScreenReport()
        r.next(lockScreen)
        assertNull(r.next(lockScreen))
        r.reset() // new socket: the hub knows nothing
        assertEquals(lockScreen.message(), r.next(lockScreen))
        assertNull(r.next(lockScreen))
    }

    // ---- KeepAwake: the deadline moves with each request ----

    @Test fun deadlineMovesAndReleasesAtTheLatest() {
        val k = KeepAwake()
        assertEquals(120_000L, k.request(now = 0, keepAwakeS = 120))
        assertEquals(150_000L, k.request(now = 30_000, keepAwakeS = 120)) // moved later
        assertFalse(k.expire(120_000)) // the first deadline's timer: still held
        assertTrue(k.holding(149_999))
        assertTrue(k.expire(150_000))
        assertFalse(k.holding(150_000))
        assertNull(k.deadline)
    }

    @Test fun laterShorterRequestWinsAndZeroReleases() {
        val k = KeepAwake()
        k.request(now = 0, keepAwakeS = 600)
        assertEquals(15_000L, k.request(now = 5_000, keepAwakeS = 10))
        assertNull(k.request(now = 6_000, keepAwakeS = 0))
        assertFalse(k.holding(6_000))
        assertTrue(k.expire(7_000))
    }

    @Test fun keepAwakeIsCappedAtTheContractMax() {
        assertEquals(3_600_000L, KeepAwake().request(now = 0, keepAwakeS = 99_999))
    }

    // ---- Wake.settle: when to answer ----

    private fun TestScope.settle(read: () -> ScreenFacts, prompt: () -> Boolean = { false }) =
        async { Wake.settle(read, prompt, now = { currentTime }) }

    @Test fun alreadyOnAndUnlockedAnswersAtOnce() = runTest {
        val o = settle({ unlocked }).await()
        assertEquals(WakeOutcome(ok = true, screenOn = true, locked = false), o)
        assertEquals(0L, currentTime)
    }

    @Test fun securePhoneAnswersAfterThePromptSettles() = runTest {
        // Screen comes on at 400 ms, the prompt is asked for at 600 ms.
        val o = settle({ if (currentTime >= 400) lockScreen else off }, { currentTime >= 600 }).await()
        assertEquals(WakeOutcome(ok = true, screenOn = true, locked = true), o)
        assertEquals(600L + Wake.PROMPT_SETTLE_MS, currentTime)
    }

    @Test fun swipeLockAnswersOnceDismissed() = runTest {
        val swipe = ScreenFacts(screenOn = true, locked = true, secure = false)
        val o = settle({ if (currentTime >= 700) swipe.copy(locked = false) else swipe }, { true }).await()
        assertEquals(WakeOutcome(ok = true, screenOn = true, locked = false), o)
        assertEquals(700L, currentTime)
    }

    @Test fun givesUpWhenTheScreenStaysOff() = runTest {
        val o = settle({ off }, { true }).await()
        assertEquals(WakeOutcome(ok = false, screenOn = false, locked = true), o)
        assertEquals(Wake.TIMEOUT_MS, currentTime)
    }

    @Test fun lockedWithoutPromptIsNotOk() = runTest {
        // The screen came on but the unlock prompt was never asked for (our activity didn't start).
        val o = settle({ lockScreen }, { false }).await()
        assertEquals(WakeOutcome(ok = false, screenOn = true, locked = true), o)
    }

    // ---- Wake.plan: what a wake_req may touch ----

    @Test fun keepAwakeOnlyTouchesNothingButTheDeadline() {
        for (f in listOf(off, lockScreen, unlocked)) for (pending in listOf(false, true)) {
            assertEquals(WakePlan(turnOn = false, startActivity = false, settle = false), Wake.plan(wake = false, before = f, promptPending = pending))
        }
        // Answered at once with the screen as it is: a phone locked on purpose stays dark and locked.
        assertEquals(WakeOutcome(ok = true, screenOn = false, locked = true), Wake.keptAwake(off))
        assertEquals(WakeOutcome(ok = true, screenOn = true, locked = false), Wake.keptAwake(unlocked))
    }

    @Test fun realWakeTurnsOnAndAsksForThePrompt() {
        assertEquals(WakePlan(turnOn = true, startActivity = true, settle = true), Wake.plan(wake = true, before = off, promptPending = false))
        assertEquals(WakePlan(turnOn = false, startActivity = true, settle = true), Wake.plan(wake = true, before = lockScreen, promptPending = false))
        assertEquals(WakePlan(turnOn = false, startActivity = false, settle = true), Wake.plan(wake = true, before = unlocked, promptPending = false))
    }

    @Test fun realWakeWhileThePromptIsUpLeavesItAlone() {
        // The Clicker may be typing into it: starting WakeActivity again could bring the prompt up afresh.
        assertEquals(WakePlan(turnOn = false, startActivity = false, settle = true), Wake.plan(wake = true, before = lockScreen, promptPending = true))
        // A dark screen has no prompt on view: turn it on as usual.
        assertEquals(WakePlan(turnOn = true, startActivity = true, settle = true), Wake.plan(wake = true, before = off, promptPending = true))
    }

    // ---- UnlockPrompt: asked at most once while it is up ----

    @Test fun promptIsNotAskedForAgainWhileUp() {
        val p = UnlockPrompt()
        assertFalse(p.shouldAsk(locked = false))
        assertTrue(p.shouldAsk(locked = true))
        assertFalse(p.askedSince(0))
        p.asked(now = 1_000)
        assertTrue(p.pending)
        assertFalse(p.shouldAsk(locked = true)) // a second wake_req: the digits typed so far stay
        assertTrue(p.askedSince(5_000)) // ... and that request counts the prompt as asked for
        p.ended()
        assertFalse(p.pending)
        assertTrue(p.shouldAsk(locked = true))
        assertTrue(p.askedSince(1_000))
        assertFalse(p.askedSince(1_001))
    }

    @Test fun secondWakeSettlesOnThePromptAlreadyUp() = runTest {
        val p = UnlockPrompt()
        p.asked(now = 0)
        val o = settle({ lockScreen }, { p.askedSince(currentTime + 10_000) }).await()
        assertEquals(WakeOutcome(ok = true, screenOn = true, locked = true), o)
    }

    // ---- PhoneProtocol: wake_req → wake ----

    private class Port(val outcome: WakeOutcome?, val facts: ScreenFacts? = null) : PhoneProtocol.Port {
        var asked: Int? = null
        override suspend fun frame(req: FrameRequest): FrameResult = FrameResult.Err(FrameErrorCode.internal)
        override suspend fun setClipboard(text: String) = true
        override fun screen() = facts
        var wakeFlag: Boolean? = null
        override suspend fun wake(keepAwakeS: Int, wake: Boolean): WakeOutcome {
            asked = keepAwakeS; wakeFlag = wake; return outcome ?: error("boom")
        }
    }

    @Test fun keepAwakeOnlyRequestReachesThePortAsWakeFalse() = runTest {
        val port = Port(WakeOutcome(ok = true, screenOn = false, locked = true))
        val reply = PhoneProtocol(port).handle(Fixtures.text("WakeRequest.keep_awake.json"))
        assertEquals(120, port.asked)
        assertEquals(false, port.wakeFlag)
        assertEquals("""{"t":"wake","id":"w_2","ok":true,"screenOn":false,"locked":true}""", reply)
        // Absent = a real wake (older hubs).
        PhoneProtocol(port).handle(Fixtures.text("WakeRequest.default.json"))
        assertEquals(true, port.wakeFlag)
    }

    @Test fun answersWakeWithItsId() = runTest {
        val port = Port(WakeOutcome(ok = true, screenOn = true, locked = true))
        val reply = PhoneProtocol(port).handle(Fixtures.text("WakeRequest.default.json"))
        assertEquals(Fixtures.json("WakeResponse.default.json"), Json.parseToJsonElement(reply!!))
        assertEquals(120, port.asked)
    }

    @Test fun failingWakeAnswersNotOkWithTheScreen() = runTest {
        val reply = PhoneProtocol(Port(null, off)).handle("""{"t":"wake_req","id":"w","keepAwakeS":0}""")
        val o = Json.parseToJsonElement(reply!!).jsonObject
        assertEquals("false", o["ok"]!!.jsonPrimitive.content)
        assertEquals("false", o["screenOn"]!!.jsonPrimitive.content)
        assertEquals("true", o["locked"]!!.jsonPrimitive.content)
    }

    @Test fun portWithoutWakeSaysNo() = runTest {
        val port = object : PhoneProtocol.Port {
            override suspend fun frame(req: FrameRequest): FrameResult = FrameResult.Err(FrameErrorCode.internal)
            override suspend fun setClipboard(text: String) = true
        }
        val reply = PhoneProtocol(port).handle("""{"t":"wake_req","id":"w"}""")
        assertEquals("""{"t":"wake","id":"w","ok":false,"screenOn":false,"locked":false}""", reply)
    }
}
