package pb.core.setup

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class AttachFlowTest {
    private val clickerA = FoundClicker("AA:AA", "Clicker-F429-T", -48, bonded = false)
    private val clickerB = FoundClicker("BB:BB", "Clicker-77C0-T", -70, bonded = false)

    private fun status(fw: String = "0.3.0", wifi: WifiState = WifiState.CONNECTED, ssid: String? = "Home", server: ServerState = ServerState.ONLINE,
                       rigId: String? = "rig_01", err: String? = null) =
        SetupStatus(fw = fw, mode = "touch", wifi = wifi, ssid = ssid, server = server, rigId = rigId, err = err, bleConnected = true)

    /** A scripted Clicker. Commands change its status shortly after they are written, like the firmware's notifications. */
    private class FakeRadio(private val scope: CoroutineScope, var byAddress: MutableMap<String, SetupStatus>) : ClickerRadio {
        var on = true
        var nearby = mutableListOf<FoundClicker>()
        var connectFails = 0
        var claimError: RadioException? = null
        var wifiPassword = "password1"
        /** What set_server leads to, in order (one entry per set_server). */
        var serverOutcomes = ArrayDeque(listOf(ServerState.ONLINE))
        var networks = listOf(WifiNetwork("Cafe", -40, true), WifiNetwork("Home", -60, true))
        var wifiScans = 0
        var rebonds = 0
        var released = 0
        val sent = mutableListOf<SetupCommand>()
        val scans = mutableListOf<Set<String>>()
        private var connected: String? = null
        private val notes = MutableSharedFlow<SetupStatus>(extraBufferCapacity = 32)

        val current: SetupStatus get() = byAddress.getValue(connected!!)
        /** After [afterMs], the status changes by [change] (applied then) and the Clicker notifies it. */
        fun push(afterMs: Long, change: (SetupStatus) -> SetupStatus) = scope.launch {
            delay(afterMs)
            val s = change(current)
            byAddress[connected!!] = s
            notes.emit(s)
        }

        override fun bluetoothOn() = on
        override suspend fun scan(timeoutMs: Long, exclude: Set<String>): List<FoundClicker> {
            scans += exclude.toSet()
            delay(1_000)
            return FoundClicker.strongestFirst(nearby.filter { it.address !in exclude })
        }
        override suspend fun connect(clicker: FoundClicker) {
            delay(500)
            if (connectFails > 0) { connectFails--; throw RadioException(StepWords.PAIRING_FAILED) }
            connected = clicker.address
        }
        override suspend fun readStatus() = current
        override suspend fun send(cmd: SetupCommand) {
            SetupMessages.validate(cmd)
            sent += cmd
            when (cmd) {
                is SetupCommand.Claim -> claimError?.let { throw it } ?: run { byAddress[connected!!] = current.copy(phoneId = cmd.phoneId) }
                is SetupCommand.SetWifi -> {
                    push(100) { it.copy(wifi = WifiState.CONNECTING, ssid = cmd.ssid, err = null) }
                    push(3_000) { if (cmd.password == wifiPassword) it.copy(wifi = WifiState.CONNECTED, ssid = cmd.ssid, err = null)
                        else it.copy(wifi = WifiState.FAILED, ssid = null, err = "wrong_password") }
                }
                is SetupCommand.SetServer -> {
                    val outcome = serverOutcomes.removeFirstOrNull() ?: ServerState.ONLINE
                    push(100) { it.copy(server = ServerState.CONNECTING, rigId = cmd.rigId) }
                    if (outcome != ServerState.CONNECTING) push(2_000) { it.copy(server = outcome, rigId = cmd.rigId) }
                }
                else -> Unit
            }
        }
        override suspend fun awaitStatus(timeoutMs: Long, includeCurrent: Boolean, until: (SetupStatus) -> Boolean): SetupStatus? =
            withTimeoutOrNull(timeoutMs) {
                if (includeCurrent && until(current)) return@withTimeoutOrNull current
                notes.first(until)
            }
        override suspend fun scanWifi(timeoutMs: Long): List<WifiNetwork> { wifiScans++; delay(1_500); return networks }
        override fun phoneSsid(): String? = "\"Home\""
        override suspend fun bondForThisPhone(clicker: FoundClicker): Boolean { rebonds++; return true }
        override fun release() { released++ }
    }

    /** The server: knows some Clickers; says the Clicker is connected here after [connectedAfter] status calls. */
    private class FakeServer : AttachServer {
        val known = mutableSetOf("rig_01")
        var attachError: AppApiException? = null
        var connectedAfter = 0
        var neverConnected = false
        var bridgeOnline = true
        var ack = DeviceAck(id = "a", ok = true, durMs = 60)
        val calls = mutableListOf<String>()
        private var statusCalls = 0
        var attached: String? = null

        fun hub(): RigStatus {
            val id = attached ?: return RigStatus("phone:ph_a", false, null, RigStatus.Bridge(false, bleConnected = false), RigStatus.Phone(true),
                listOf(RigStatus.RigPhone("ph_a", "iQOO", "android", true, true)), null, "ph_a")
            val connected = !neverConnected && statusCalls > connectedAfter
            return RigStatus(id, false, null, RigStatus.Bridge(bridgeOnline, "0.3.0", "touch", connected), RigStatus.Phone(true),
                listOf(RigStatus.RigPhone("ph_a", "iQOO", "android", true, true, attach = "attached", clickerConnected = connected)),
                RigStatus.Clicker(id, "Clicker F429", "0.3.0"), "ph_a")
        }
        override suspend fun status(): RigStatus { statusCalls++; return hub() }
        override suspend fun attach(clickerId: String): RigStatus {
            calls += "attach $clickerId"
            attachError?.let { throw it }
            if (clickerId !in known) throw AppApiException("not_found", "Clicker")
            attached = clickerId
            return hub()
        }
        override suspend fun newClicker(): AppNewClickerResponse {
            calls += "new"
            known += "rig_new"; attached = "rig_new"
            return AppNewClickerResponse("rig_new", "bt_new", "https://esp-auto.test")
        }
        override suspend fun bridgeToken(): String { calls += "token"; return "bt_rotated" }
        override suspend fun testTap(x: Double, y: Double): DeviceAck { calls += "tap"; return ack }
    }

    private class Rig(scope: TestScope, statuses: MutableMap<String, SetupStatus>, phone: String? = "ph_a") {
        val radio = FakeRadio(scope.backgroundScope, statuses)
        val server = FakeServer()
        val reports = mutableListOf<SetupProgressRequest>()
        var tap: TapOutcome = TapOutcome.Landed
        val reporter = ProgressReporter(scope.backgroundScope, { reports += it })
        val flow = AttachFlow(scope.backgroundScope, radio, server, { send -> send(0.5, 0.3); tap }, reporter, { phone }, { "https://esp-auto.test" })
        val state get() = flow.state.value
    }

    private fun r(step: SetupStep, state: StepState, detail: String? = null) = SetupProgressRequest(step, state, detail)

    // ---- the branches ----

    @Test fun `a Clicker already online in this account needs Bluetooth only`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status()))
        rig.radio.nearby += listOf(clickerB, clickerA)
        rig.flow.start(AttachFlow.Mode.FROM_PHONE)
        settle()
        assertTrue(rig.state.finished); assertNull(rig.state.failure)
        assertEquals("Clicker F429", rig.state.clickerName) // the strongest was picked
        assertEquals(listOf<SetupCommand>(SetupCommand.Claim("ph_a")), rig.radio.sent)
        assertEquals(listOf("attach rig_01", "tap"), rig.server.calls)
        assertEquals(0, rig.radio.wifiScans)
        assertEquals(listOf(
            r(SetupStep.CLICKER_FOUND, StepState.ACTIVE), r(SetupStep.CLICKER_FOUND, StepState.DONE, "Clicker F429"),
            r(SetupStep.CLICKER_CONNECTED, StepState.ACTIVE), r(SetupStep.CLICKER_CONNECTED, StepState.DONE),
            r(SetupStep.CLICKER_WIFI, StepState.SKIPPED, "Not needed"), r(SetupStep.CLICKER_ONLINE, StepState.DONE),
            r(SetupStep.TEST_TAP, StepState.ACTIVE), r(SetupStep.TEST_TAP, StepState.DONE, "Tapped"), r(SetupStep.READY, StepState.DONE),
        ), rig.reports)
        assertTrue(rig.radio.released > 0)
    }

    @Test fun `a brand-new Clicker gets Wi-Fi (current network preselected) and its server settings`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status(wifi = WifiState.UNSET, ssid = null, server = ServerState.UNSET, rigId = null)))
        rig.radio.nearby += clickerA
        rig.flow.start(AttachFlow.Mode.FROM_PHONE)
        settle()
        val ask = rig.state.wifi!!
        assertEquals("Home", ask.preselected?.ssid)   // the phone's own network, though Cafe is stronger
        assertEquals(listOf("Cafe", "Home"), ask.networks.map { it.ssid })
        assertNull(ask.error)
        rig.flow.joinWifi("Home", "password1")
        settle()
        assertTrue(rig.state.finished)
        assertEquals(listOf(SetupCommand.Claim("ph_a"), SetupCommand.SetWifi("Home", "password1"),
            SetupCommand.SetServer("https://esp-auto.test", "rig_new", "bt_new")), rig.radio.sent)
        assertEquals(listOf("new", "tap"), rig.server.calls) // never attach: POST /app/clickers attaches it
        assertEquals(listOf(
            r(SetupStep.CLICKER_FOUND, StepState.ACTIVE), r(SetupStep.CLICKER_FOUND, StepState.DONE, "Clicker F429"),
            r(SetupStep.CLICKER_CONNECTED, StepState.ACTIVE), r(SetupStep.CLICKER_CONNECTED, StepState.DONE),
            r(SetupStep.CLICKER_WIFI, StepState.ACTIVE), r(SetupStep.CLICKER_WIFI, StepState.DONE, "Home"),
            r(SetupStep.CLICKER_ONLINE, StepState.ACTIVE), r(SetupStep.CLICKER_ONLINE, StepState.DONE),
            r(SetupStep.TEST_TAP, StepState.ACTIVE), r(SetupStep.TEST_TAP, StepState.DONE, "Tapped"), r(SetupStep.READY, StepState.DONE),
        ), rig.reports)
    }

    @Test fun `a Clicker with settings for another server is set up as new for this one, Wi-Fi kept`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status(rigId = "rig_elsewhere")))
        rig.radio.nearby += clickerA
        rig.flow.start(AttachFlow.Mode.FROM_PHONE)
        settle()
        assertTrue(rig.state.finished)
        assertEquals(listOf("attach rig_elsewhere", "new", "tap"), rig.server.calls)
        assertEquals(StepState.SKIPPED, rig.state.row(SetupStep.CLICKER_WIFI)!!.state)
        assertEquals(SetupCommand.SetServer("https://esp-auto.test", "rig_new", "bt_new"), rig.radio.sent.last())
    }

    @Test fun `a known Clicker that is off Wi-Fi gets Wi-Fi again and comes online`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status(wifi = WifiState.FAILED, ssid = null, server = ServerState.CONNECTING, err = "no_ap")))
        rig.radio.nearby += clickerA
        rig.flow.start(AttachFlow.Mode.FROM_PHONE)
        settle()
        rig.flow.joinWifi("Home", "password1")
        // The firmware goes online by itself once it is on Wi-Fi again.
        rig.radio.push(5_000) { it.copy(server = ServerState.ONLINE) }
        settle()
        assertTrue(rig.state.finished)
        assertEquals(listOf("attach rig_01", "tap"), rig.server.calls)
        assertFalse(rig.radio.sent.any { it is SetupCommand.SetServer })
    }

    @Test fun `a known Clicker whose key was refused gets a fresh one`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status(server = ServerState.AUTH_FAILED)))
        rig.radio.nearby += clickerA
        rig.flow.start(AttachFlow.Mode.FROM_PHONE)
        settle()
        assertTrue(rig.state.finished)
        assertEquals(listOf("attach rig_01", "token", "tap"), rig.server.calls)
        assertEquals(SetupCommand.SetServer("https://esp-auto.test", "rig_01", "bt_rotated"), rig.radio.sent.last())
    }

    @Test fun `auth refused after set_server rotates the key once, then gives up in words`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status(wifi = WifiState.CONNECTED, server = ServerState.UNSET, rigId = null)))
        rig.radio.nearby += clickerA
        rig.radio.serverOutcomes = ArrayDeque(listOf(ServerState.AUTH_FAILED, ServerState.ONLINE))
        rig.flow.start(AttachFlow.Mode.FROM_PHONE)
        settle()
        assertTrue(rig.state.finished)
        assertEquals(listOf("new", "token", "tap"), rig.server.calls)

        val again = Rig(this, mutableMapOf(clickerA.address to status(wifi = WifiState.CONNECTED, server = ServerState.UNSET, rigId = null)))
        again.radio.nearby += clickerA
        again.radio.serverOutcomes = ArrayDeque(listOf(ServerState.AUTH_FAILED, ServerState.AUTH_FAILED))
        again.flow.start(AttachFlow.Mode.FROM_PHONE)
        settle()
        assertEquals(AttachFlow.Failure(SetupStep.CLICKER_ONLINE, "esp-auto didn't accept the Clicker. Try again."), again.state.failure)
    }

    @Test fun `attach started on the computer does the Bluetooth part only, then the test tap`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status()))
        rig.radio.nearby += clickerA
        rig.server.attached = "rig_01"
        rig.flow.start(AttachFlow.Mode.BLUETOOTH_ONLY, expectedClickerId = "rig_01")
        settle()
        assertTrue(rig.state.finished)
        assertEquals(listOf("tap"), rig.server.calls)
        assertEquals(listOf<SetupCommand>(SetupCommand.Claim("ph_a")), rig.radio.sent)
        assertEquals(r(SetupStep.CLICKER_WIFI, StepState.SKIPPED, "Not needed"), rig.reports.first { it.step == SetupStep.CLICKER_WIFI })
        assertEquals(r(SetupStep.CLICKER_ONLINE, StepState.SKIPPED, "Not needed"), rig.reports.first { it.step == SetupStep.CLICKER_ONLINE })
    }

    @Test fun `finishing with the wrong Clicker nearby skips it on the retry`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status(rigId = "rig_other"), clickerB.address to status()))
        rig.radio.nearby += listOf(clickerA, clickerB)
        rig.server.attached = "rig_01"
        rig.flow.start(AttachFlow.Mode.BLUETOOTH_ONLY, expectedClickerId = "rig_01")
        settle()
        assertEquals(AttachFlow.Failure(SetupStep.CLICKER_FOUND, StepWords.WRONG_CLICKER), rig.state.failure)
        assertNull(rig.state.row(SetupStep.CLICKER_CONNECTED)!!.state) // back to pending
        rig.flow.retry()
        settle()
        assertTrue(rig.state.finished)
        assertEquals(setOf(clickerA.address), rig.radio.scans.last())
        assertEquals("Clicker 77C0", rig.state.clickerName)
    }

    @Test fun `older firmware rejecting claim with ATT 0x13 is ignored`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status(fw = "0.2.0")))
        rig.radio.nearby += clickerA
        rig.radio.claimError = RadioException("rejected", gattStatus = 0x13)
        rig.flow.start(AttachFlow.Mode.FROM_PHONE)
        settle()
        assertTrue(rig.state.finished)
        assertEquals(StepState.DONE, rig.state.row(SetupStep.CLICKER_CONNECTED)!!.state)
    }

    @Test fun `0x13 is ignored on any firmware, other rejections only on older firmware`() = runTest {
        val newFw = Rig(this, mutableMapOf(clickerA.address to status(fw = "0.3.0")))
        newFw.radio.nearby += clickerA
        newFw.radio.claimError = RadioException("rejected", gattStatus = 0x13)
        newFw.flow.start(AttachFlow.Mode.FROM_PHONE); settle()
        assertTrue(newFw.state.finished)

        val oldOther = Rig(this, mutableMapOf(clickerA.address to status(fw = "0.2.0")))
        oldOther.radio.nearby += clickerA
        oldOther.radio.claimError = RadioException("rejected", gattStatus = 0x03)
        oldOther.flow.start(AttachFlow.Mode.FROM_PHONE); settle()
        assertTrue(oldOther.state.finished)

        val newOther = Rig(this, mutableMapOf(clickerA.address to status(fw = "0.3.0")))
        newOther.radio.nearby += clickerA
        newOther.radio.claimError = RadioException("rejected", gattStatus = 0x05)
        newOther.flow.start(AttachFlow.Mode.FROM_PHONE); settle()
        assertEquals(AttachFlow.Failure(SetupStep.CLICKER_CONNECTED, StepWords.PAIRING_FAILED), newOther.state.failure)
    }

    @Test fun `without a phone id (an old link not yet resolved) claim is skipped`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status()), phone = null)
        rig.radio.nearby += clickerA
        rig.flow.start(AttachFlow.Mode.FROM_PHONE); settle()
        assertTrue(rig.state.finished)
        assertTrue(rig.radio.sent.none { it is SetupCommand.Claim })
    }

    // ---- failures and retries ----

    @Test fun `Bluetooth off, then no Clicker nearby, then found on the retry`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status()))
        rig.radio.on = false
        rig.flow.start(AttachFlow.Mode.FROM_PHONE); settle()
        assertEquals(AttachFlow.Failure(SetupStep.CLICKER_FOUND, StepWords.BLUETOOTH_OFF, bluetoothOff = true), rig.state.failure)
        rig.radio.on = true
        rig.flow.retry(); settle()
        assertEquals(AttachFlow.Failure(SetupStep.CLICKER_FOUND, StepWords.NO_CLICKER), rig.state.failure)
        assertEquals(r(SetupStep.CLICKER_FOUND, StepState.FAILED, StepWords.NO_CLICKER), rig.reports.last())
        rig.radio.nearby += clickerA
        rig.flow.retry(); settle()
        assertTrue(rig.state.finished); assertNull(rig.state.failure)
    }

    @Test fun `a pairing that didn't finish fails at connected and scans again on retry`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status()))
        rig.radio.nearby += clickerA
        rig.radio.connectFails = 1
        rig.flow.start(AttachFlow.Mode.FROM_PHONE); settle()
        assertEquals(AttachFlow.Failure(SetupStep.CLICKER_CONNECTED, StepWords.PAIRING_FAILED), rig.state.failure)
        assertEquals(StepState.DONE, rig.state.row(SetupStep.CLICKER_FOUND)!!.state)
        rig.flow.retry(); settle()
        assertTrue(rig.state.finished)
        assertEquals(2, rig.radio.scans.size)
    }

    @Test fun `a wrong Wi-Fi password asks again with the reason, and Rescan scans again`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status(wifi = WifiState.UNSET, ssid = null, server = ServerState.UNSET, rigId = null)))
        rig.radio.nearby += clickerA
        rig.flow.start(AttachFlow.Mode.FROM_PHONE); settle()
        rig.flow.rescanWifi(); settle()
        assertEquals(2, rig.radio.wifiScans)
        rig.flow.joinWifi("Home", "wrongpass1"); settle()
        assertEquals(WifiList.explain("wrong_password"), rig.state.wifi!!.error)
        assertEquals(r(SetupStep.CLICKER_WIFI, StepState.FAILED, WifiList.explain("wrong_password")), rig.reports.last())
        assertEquals(2, rig.radio.wifiScans) // the list is kept for the second try
        rig.flow.joinWifi("Home", "password1"); settle()
        assertTrue(rig.state.finished)
        assertEquals(listOf("new", "tap"), rig.server.calls)
        assertEquals(listOf(r(SetupStep.CLICKER_WIFI, StepState.ACTIVE), r(SetupStep.CLICKER_WIFI, StepState.FAILED, WifiList.explain("wrong_password")),
            r(SetupStep.CLICKER_WIFI, StepState.ACTIVE), r(SetupStep.CLICKER_WIFI, StepState.DONE, "Home")),
            rig.reports.filter { it.step == SetupStep.CLICKER_WIFI })
    }

    @Test fun `a too-short password is refused before anything is sent`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status(wifi = WifiState.UNSET, ssid = null, server = ServerState.UNSET, rigId = null)))
        rig.radio.nearby += clickerA
        rig.flow.start(AttachFlow.Mode.FROM_PHONE); settle()
        rig.flow.joinWifi("Home", "short"); settle()
        assertEquals("A Wi-Fi password has at least 8 characters", rig.state.wifi!!.error)
        assertTrue(rig.radio.sent.none { it is SetupCommand.SetWifi })
    }

    @Test fun `a brand-new Clicker that can't get online keeps its new settings across a retry`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status(wifi = WifiState.CONNECTED, server = ServerState.UNSET, rigId = null)))
        rig.radio.nearby += clickerA
        rig.radio.serverOutcomes = ArrayDeque(listOf(ServerState.CONNECTING, ServerState.ONLINE)) // first never gets online
        rig.flow.start(AttachFlow.Mode.FROM_PHONE); settle()
        assertEquals(AttachFlow.Failure(SetupStep.CLICKER_ONLINE, StepWords.CANT_REACH), rig.state.failure)
        // The Clicker kept its settings for this server, but isn't online: the retry knows it (no second POST /app/clickers).
        rig.flow.retry(); settle()
        assertTrue(rig.state.finished)
        assertEquals(1, rig.server.calls.count { it == "new" })
    }

    @Test fun `a task holding the Clicker stops the attach in words`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status()))
        rig.radio.nearby += clickerA
        rig.server.attachError = AppApiException("busy", "a task is running")
        rig.flow.start(AttachFlow.Mode.FROM_PHONE); settle()
        assertEquals(AttachFlow.Failure(SetupStep.CLICKER_CONNECTED, StepWords.BUSY), rig.state.failure)
        rig.server.attachError = null
        rig.flow.retry(); settle()
        assertTrue(rig.state.finished)
    }

    @Test fun `online on the Clicker but never seen by the server`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status(server = ServerState.UNSET, rigId = null)))
        rig.radio.nearby += clickerA
        rig.server.bridgeOnline = false
        rig.flow.start(AttachFlow.Mode.FROM_PHONE); settle()
        assertEquals(SetupStep.CLICKER_ONLINE, rig.state.failure!!.step)
        assertTrue(rig.state.failure!!.detail.contains("doesn't see it yet"))
    }

    @Test fun `waits for the Clicker to connect here, bonding this phone's identity once`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status()))
        rig.radio.nearby += clickerA
        rig.server.connectedAfter = 15 // ~30 s of polling: the Clicker restarted in this phone's mode
        rig.flow.start(AttachFlow.Mode.FROM_PHONE); settle()
        assertTrue(rig.state.finished)
        assertEquals(1, rig.radio.rebonds)
    }

    @Test fun `never connected here stops at the test tap`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status()))
        rig.radio.nearby += clickerA
        rig.server.neverConnected = true
        rig.flow.start(AttachFlow.Mode.FROM_PHONE); settle()
        assertEquals(AttachFlow.Failure(SetupStep.TEST_TAP, StepWords.NOT_HERE), rig.state.failure)
        assertFalse(rig.state.waitingHere)
    }

    @Test fun `a refused or missed test tap fails with the reason, and the retry passes`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status()))
        rig.radio.nearby += clickerA
        rig.server.ack = DeviceAck(id = "a", ok = false, err = "ble_disconnected", durMs = 0)
        rig.flow.start(AttachFlow.Mode.FROM_PHONE); settle()
        assertEquals(AttachFlow.Failure(SetupStep.TEST_TAP, AttachFlow.explainAck("ble_disconnected")), rig.state.failure)
        rig.server.ack = DeviceAck(id = "a", ok = true, durMs = 60)
        rig.tap = TapOutcome.Missed(StepWords.TAP_MISSED)
        rig.flow.retry(); settle()
        assertEquals(AttachFlow.Failure(SetupStep.TEST_TAP, StepWords.TAP_MISSED), rig.state.failure)
        assertEquals(r(SetupStep.TEST_TAP, StepState.FAILED, StepWords.TAP_MISSED), rig.reports.last())
        rig.tap = TapOutcome.Landed
        rig.flow.retry(); settle()
        assertTrue(rig.state.finished)
        assertEquals(r(SetupStep.READY, StepState.DONE), rig.reports.last())
    }

    @Test fun `leaving during Wi-Fi reports the step as stopped and resets`() = runTest {
        val rig = Rig(this, mutableMapOf(clickerA.address to status(wifi = WifiState.UNSET, ssid = null, server = ServerState.UNSET, rigId = null)))
        rig.radio.nearby += clickerA
        rig.flow.start(AttachFlow.Mode.FROM_PHONE); settle()
        assertNotNull(rig.state.wifi)
        rig.flow.cancel(); settle()
        assertEquals(r(SetupStep.CLICKER_WIFI, StepState.FAILED, StepWords.STOPPED), rig.reports.last())
        assertFalse(rig.state.running); assertNull(rig.state.wifi)
        assertTrue(rig.state.rows.all { it.state == null })
    }

    @Test fun `Clicker names read as the product word`() {
        assertEquals("Clicker F429", FoundClicker("a", "Clicker-F429-T", null, false).displayName)
        assertEquals("Clicker F429", FoundClicker("a", "PhoneBridge-f429-A", null, false).displayName)
        assertEquals("Clicker", FoundClicker("a", null, null, false).displayName)
        assertEquals("Clicker", FoundClicker("a", "Galaxy Buds", null, false).displayName)
        assertEquals(listOf("b", "a", "c"), FoundClicker.strongestFirst(listOf(FoundClicker("a", null, -70, false), FoundClicker("b", null, -40, false),
            FoundClicker("c", null, null, true))).map { it.address })
    }

    // ---- Use it here ----

    private class FakeUse(var refuse: AppApiException? = null, var connectAfter: Int = 0) : UseServer {
        var calls = 0
        private fun st(connected: Boolean) = RigStatus("rig_01", false, null, RigStatus.Bridge(true, "0.3.0", "touch", connected), RigStatus.Phone(true),
            listOf(RigStatus.RigPhone("ph_a", "iQOO", "android", true, true, clickerConnected = connected)), RigStatus.Clicker("rig_01", "Clicker F429"), "ph_a")
        override suspend fun useClicker(): RigStatus { refuse?.let { throw it }; return st(connectAfter == 0) }
        override suspend fun status(): RigStatus { calls++; return st(calls >= connectAfter) }
    }

    @Test fun `use it here connects, waits, or says why not`() = runTest {
        assertTrue(UseHere.run(FakeUse()) is UseHere.Result.Connected)
        val later = FakeUse(connectAfter = 5)
        assertTrue(UseHere.run(later) is UseHere.Result.Connected)
        assertEquals(5, later.calls)
        val never = UseHere.run(FakeUse(connectAfter = 1_000), timeoutMs = 10_000)
        assertEquals(UseHere.NOT_YET, (never as UseHere.Result.Waiting).text)
        assertEquals(UseHere.Result.Refused("A task is running with the Clicker. Try again when it ends."),
            UseHere.run(FakeUse(refuse = AppApiException("busy", "x"))))
        assertEquals(UseHere.Result.Refused("Update the Clicker to 0.3.0 to switch between two Android phones"),
            UseHere.run(FakeUse(refuse = AppApiException("conflict", "Update the Clicker to 0.3.0 to switch between two Android phones"))))
    }

    /**
     * Runs everything due in the next 10 virtual minutes, background work included (advanceUntilIdle stops once only
     * background tasks are left, and the flow and the reporter run in backgroundScope).
     */
    private fun TestScope.settle() { advanceTimeBy(600_000); runCurrent() }
}
