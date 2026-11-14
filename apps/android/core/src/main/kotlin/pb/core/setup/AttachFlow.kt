package pb.core.setup

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** An /app/\* call failed. [code] is the ApiError code ("http_<status>" / "network" otherwise); the message is for people. */
open class AppApiException(val code: String, message: String) : Exception(message)

/** A Bluetooth step failed. [gattStatus] is the ATT/GATT status when the Clicker rejected a write. */
class RadioException(message: String, val gattStatus: Int? = null) : Exception(message)

/** A Clicker seen in the Bluetooth scan (it advertises the setup service in every mode). */
data class FoundClicker(val address: String, val bleName: String?, val rssi: Int?, val bonded: Boolean) {
    /** "Clicker-F429-T" (fw ≥ 0.3.0) or "PhoneBridge-F429-T" (older) → "F429". */
    val stem: String? get() = bleName?.let { n ->
        val m = NAME.matchEntire(n.trim()) ?: return@let null
        m.groupValues[2].uppercase()
    }

    /** What people see: "Clicker F429". */
    val displayName: String get() = stem?.let { "Clicker $it" } ?: "Clicker"

    companion object {
        private val NAME = Regex("(?i)(Clicker|PhoneBridge)-([0-9A-F]{2,8})(?:-[A-Z])?")

        /** Whether [name] is a Clicker's Bluetooth name (the scan filter is the setup service; this is for bonded lists). */
        fun isClickerName(name: String?): Boolean = name != null && NAME.matchEntire(name.trim()) != null

        /** Strongest first; a Clicker with no signal reading (only known from the bond list) last. */
        fun strongestFirst(list: List<FoundClicker>): List<FoundClicker> = list.sortedByDescending { it.rssi ?: Int.MIN_VALUE }
    }
}

/** The Bluetooth side of attaching (the app implements it with Android's GATT; tests with a fake). */
interface ClickerRadio {
    fun bluetoothOn(): Boolean
    /** Scans for Clickers for up to [timeoutMs] (stops early once the list settles); strongest first, [exclude]d left out. */
    suspend fun scan(timeoutMs: Long, exclude: Set<String>): List<FoundClicker>
    /** The system bond prompt (skipped when bonded), then the setup service link. Throws [RadioException]. */
    suspend fun connect(clicker: FoundClicker)
    suspend fun readStatus(): SetupStatus
    /** Writes a setup command. Throws [RadioException] (with the GATT status when the Clicker rejected it). */
    suspend fun send(cmd: SetupCommand)
    /**
     * Waits up to [timeoutMs] for a status that satisfies [until]: the current one too when [includeCurrent], else only
     * notifications that arrive after this call. Null on timeout.
     */
    suspend fun awaitStatus(timeoutMs: Long, includeCurrent: Boolean, until: (SetupStatus) -> Boolean): SetupStatus?
    /** scan_wifi and the networks the Clicker sees (empty on timeout). */
    suspend fun scanWifi(timeoutMs: Long): List<WifiNetwork>
    /** The Wi-Fi network this phone is on, when Android tells apps. */
    fun phoneSsid(): String?
    /**
     * The Clicker restarted under this phone's Bluetooth identity (its mode changed): bond that identity if this phone
     * isn't bonded with it yet (system prompt). True when a bond exists afterwards.
     */
    suspend fun bondForThisPhone(clicker: FoundClicker): Boolean
    /** Drops the setup link (the HID connection stays; Android keeps it). */
    fun release()
}

/** The server side of attaching (APP_ROUTES). Failures throw [AppApiException]. */
interface AttachServer {
    suspend fun status(): RigStatus
    suspend fun attach(clickerId: String): RigStatus
    suspend fun newClicker(): AppNewClickerResponse
    suspend fun bridgeToken(): String
    suspend fun testTap(x: Double, y: Double): DeviceAck
}

/** The test tap's screen side: where the target is, and whether the Clicker's tap landed on it. */
fun interface TestTapper {
    /** Calls [tap] with the target's normalised centre, then watches for the touch. */
    suspend fun run(tap: suspend (x: Double, y: Double) -> Unit): TapOutcome
}

sealed interface TapOutcome {
    data object Landed : TapOutcome
    data class Missed(val detail: String) : TapOutcome
}

/**
 * Attach Clicker, from the phone (decisions §4.2–4.3). One run walks the steps in order and reports each one
 * (POST /app/setup-progress) as it goes:
 *
 *  1. clicker_found: Bluetooth scan for the setup service, auto-pick the strongest.
 *  2. clicker_connected: system bond prompt + the setup link, setup `claim {phoneId}` (ATT 0x13 from older firmware
 *     is ignored), read SetupStatus. A Clicker whose id the server knows is attached with POST /app/attach.
 *  3. clicker_wifi: only a Clicker that isn't on Wi-Fi: the phone's network preselected, password only.
 *  4. clicker_online: a brand-new Clicker gets its server settings (POST /app/clickers → set_server); wait until it
 *     is online and the server sees it. A Clicker that is online already skips 3 and finishes 4 at once.
 *  5. test_tap: wait until the Clicker serves this phone over Bluetooth, then one automatic tap.
 *  6. ready.
 *
 * [Mode.BLUETOOTH_ONLY] (attach started on the computer, or Reconnect) does 1, 2 and 5 only: the Clicker is already
 * attached on the server. A failure stops at its step with plain words; [retry] runs again and keeps what it learned
 * (the chosen Clicker, a brand-new Clicker's server settings, a wrong Clicker to skip).
 */
class AttachFlow(
    private val scope: CoroutineScope,
    private val radio: ClickerRadio,
    private val server: AttachServer,
    private val tapper: TestTapper,
    private val reporter: ProgressReporter,
    private val phoneId: () -> String?,
    /** The server this phone is linked to, for re-sending a known Clicker's settings. */
    private val origin: () -> String,
    private val timing: Timing = Timing(),
) {
    enum class Mode { FROM_PHONE, BLUETOOTH_ONLY }

    data class Timing(
        val scanMs: Long = 12_000,
        val wifiScanMs: Long = 15_000,
        val wifiJoinMs: Long = 45_000,
        val onlineMs: Long = 45_000,
        val serverSeesMs: Long = 20_000,
        val hereMs: Long = 90_000,
        val rebondAfterMs: Long = 20_000,
        val pollMs: Long = 2_000,
    )

    data class Row(val step: SetupStep, val state: StepState?, val detail: String?)

    /** The Wi-Fi question: [preselected] = this phone's network if the Clicker sees it, else the strongest. */
    data class WifiAsk(val networks: List<WifiNetwork>, val preselected: WifiNetwork?, val error: String?)

    sealed interface WifiAnswer {
        data class Join(val ssid: String, val password: String) : WifiAnswer {
            override fun toString() = "Join(ssid=$ssid, password=***)"
        }
        data object Rescan : WifiAnswer
    }

    data class Failure(val step: SetupStep, val detail: String, val bluetoothOff: Boolean = false)

    data class State(
        val mode: Mode = Mode.FROM_PHONE,
        val rows: List<Row> = emptyRows(),
        val running: Boolean = false,
        val wifi: WifiAsk? = null,
        /** The network being joined, while the Clicker joins it. */
        val joining: String? = null,
        val failure: Failure? = null,
        val finished: Boolean = false,
        val clickerName: String? = null,
        /** Waiting for the Clicker to connect to this phone over Bluetooth (before the test tap). */
        val waitingHere: Boolean = false,
        /** The test tap is under way: the screen shows the target. */
        val tapping: Boolean = false,
    ) {
        val current: SetupStep? get() = rows.firstOrNull { it.state == StepState.ACTIVE || it.state == StepState.FAILED }?.step
        fun row(step: SetupStep): Row? = rows.firstOrNull { it.step == step }
    }

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state.asStateFlow()

    private var job: Job? = null
    private var mode = Mode.FROM_PHONE
    private var expectedClickerId: String? = null
    private var chosen: FoundClicker? = null
    private var creds: AppNewClickerResponse? = null
    private val excluded = mutableSetOf<String>()
    private var answer: CompletableDeferred<WifiAnswer>? = null

    /** Starts a fresh attach. [expectedClickerId]: the Clicker the server already attached (BLUETOOTH_ONLY). */
    fun start(mode: Mode, expectedClickerId: String? = null) {
        job?.cancel()
        this.mode = mode
        this.expectedClickerId = expectedClickerId
        chosen = null; creds = null; excluded.clear()
        launch()
    }

    /** Runs again after a failure, keeping what the last run learned. */
    fun retry() {
        if (job?.isActive == true) return
        launch()
    }

    /** Stops (the user left the screen). A step in progress is reported as stopped. */
    fun cancel() {
        val running = job?.isActive == true
        job?.cancel()
        job = null
        answer?.cancel()
        answer = null
        if (running) _state.value.current?.let { reporter.report(it, StepState.FAILED, StepWords.STOPPED) }
        radio.release()
        _state.value = State(mode = mode, rows = emptyRows())
    }

    fun joinWifi(ssid: String, password: String) { answer?.complete(WifiAnswer.Join(ssid.trim(), password)) }

    fun rescanWifi() { answer?.complete(WifiAnswer.Rescan) }

    private fun launch() {
        _state.value = State(mode = mode, rows = emptyRows(), running = true, clickerName = chosen?.displayName)
        job = scope.launch {
            try {
                run()
                _state.update { it.copy(running = false, finished = true, waitingHere = false, tapping = false) }
            } catch (f: StepFailed) {
                failed(f)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // Anything unexpected stops at the step in progress, in words, with Try again.
                failed(StepFailed(_state.value.current ?: SetupStep.CLICKER_FOUND, e.message ?: "Something went wrong. Try again."))
            } finally {
                withContext(NonCancellable) { radio.release() }
            }
        }
    }

    private fun failed(f: StepFailed) {
        // Steps after the failed one that had started go back to pending.
        val at = ATTACH_STEPS.indexOf(f.step)
        _state.update { s -> s.copy(rows = s.rows.map { if (ATTACH_STEPS.indexOf(it.step) > at && it.state == StepState.ACTIVE) Row(it.step, null, null) else it }) }
        set(f.step, StepState.FAILED, f.detail)
        if (f.forgetChoice) chosen = null
        _state.update { it.copy(running = false, failure = Failure(f.step, f.detail, f.bluetoothOff), wifi = null, joining = null,
            waitingHere = false, tapping = false) }
    }

    // ---- the steps ----

    private suspend fun run() {
        // 1. Find the Clicker.
        set(SetupStep.CLICKER_FOUND, StepState.ACTIVE)
        if (!radio.bluetoothOn()) throw StepFailed(SetupStep.CLICKER_FOUND, StepWords.BLUETOOTH_OFF, bluetoothOff = true)
        val c = chosen ?: radio.scan(timing.scanMs, excluded).firstOrNull { it.address !in excluded }
            ?: throw StepFailed(SetupStep.CLICKER_FOUND, StepWords.NO_CLICKER)
        chosen = c
        _state.update { it.copy(clickerName = c.displayName) }
        set(SetupStep.CLICKER_FOUND, StepState.DONE, c.displayName)

        // 2. Bond, link, claim, read who it is.
        set(SetupStep.CLICKER_CONNECTED, StepState.ACTIVE)
        try { radio.connect(c) } catch (e: RadioException) {
            throw StepFailed(SetupStep.CLICKER_CONNECTED, e.message ?: StepWords.PAIRING_FAILED, forgetChoice = true)
        }
        var st = readStatus()
        val me = phoneId()
        if (me != null) {
            try {
                radio.send(SetupCommand.Claim(me))
                st = readStatus()
            } catch (e: RadioException) {
                // Older firmware doesn't know claim (ATT 0x13). Newer firmware rejecting it is a real failure.
                val old = !Firmware.hasClickerFeatures(st.fw)
                if (e.gattStatus != SetupContract.ATT_VALUE_NOT_ALLOWED && !old) {
                    throw StepFailed(SetupStep.CLICKER_CONNECTED, StepWords.PAIRING_FAILED)
                }
            }
        }

        if (mode == Mode.BLUETOOTH_ONLY) {
            val expected = expectedClickerId
            if (expected != null && st.rigId != null && st.rigId != expected) {
                excluded += c.address
                throw StepFailed(SetupStep.CLICKER_FOUND, StepWords.WRONG_CLICKER, forgetChoice = true)
            }
            set(SetupStep.CLICKER_CONNECTED, StepState.DONE)
            set(SetupStep.CLICKER_WIFI, StepState.SKIPPED, StepWords.NOT_NEEDED)
            set(SetupStep.CLICKER_ONLINE, StepState.SKIPPED, StepWords.NOT_NEEDED)
        } else {
            // A brand-new Clicker this attach already created keeps its settings across a retry (no second POST /app/clickers).
            val mine = creds?.takeIf { st.rigId == null || st.rigId == it.clickerId }
            val known = if (mine != null) null else st.rigId?.takeIf { attachKnown(it) }
            set(SetupStep.CLICKER_CONNECTED, StepState.DONE)
            if (known != null) {
                if (st.server == ServerState.ONLINE) {
                    set(SetupStep.CLICKER_WIFI, StepState.SKIPPED, StepWords.NOT_NEEDED)
                    set(SetupStep.CLICKER_ONLINE, StepState.DONE)
                } else {
                    if (st.wifi != WifiState.CONNECTED) wifi() else set(SetupStep.CLICKER_WIFI, StepState.SKIPPED, StepWords.NOT_NEEDED)
                    set(SetupStep.CLICKER_ONLINE, StepState.ACTIVE)
                    val now = readStatus()
                    if (now.server == ServerState.UNSET || now.server == ServerState.AUTH_FAILED) {
                        sendServer(known, callServer(SetupStep.CLICKER_ONLINE) { server.bridgeToken() })
                        online(known, fresh = true, rotated = true)
                    } else {
                        online(known, fresh = false, rotated = false)
                    }
                }
            } else {
                // Brand-new to this account: create it (once per attach, kept across retries), Wi-Fi, server settings.
                val n = mine ?: callServer(SetupStep.CLICKER_CONNECTED) { server.newClicker() }.also { creds = it }
                if (st.wifi != WifiState.CONNECTED) wifi() else set(SetupStep.CLICKER_WIFI, StepState.SKIPPED, StepWords.NOT_NEEDED)
                set(SetupStep.CLICKER_ONLINE, StepState.ACTIVE)
                sendServer(n.clickerId, n.bridgeToken, n.origin)
                online(n.clickerId, fresh = true, rotated = false)
            }
        }

        // 5. The Clicker serves this phone over Bluetooth; then one tap.
        set(SetupStep.TEST_TAP, StepState.ACTIVE)
        waitHere(c)
        _state.update { it.copy(tapping = true) }
        val outcome = try {
            tapper.run { x, y ->
                val ack = server.testTap(x, y)
                if (!ack.ok) throw AppApiException(ack.err ?: "tap_failed", explainAck(ack.err))
            }
        } catch (e: AppApiException) {
            TapOutcome.Missed(e.message ?: StepWords.TAP_MISSED)
        }
        _state.update { it.copy(tapping = false) }
        when (outcome) {
            TapOutcome.Landed -> set(SetupStep.TEST_TAP, StepState.DONE, "Tapped")
            is TapOutcome.Missed -> throw StepFailed(SetupStep.TEST_TAP, outcome.detail)
        }
        set(SetupStep.READY, StepState.DONE)
    }

    /** POST /app/attach for a Clicker that already has server settings. False when this server doesn't know it. */
    private suspend fun attachKnown(clickerId: String): Boolean = try {
        server.attach(clickerId); true
    } catch (e: AppApiException) {
        when (e.code) {
            "not_found" -> false
            "busy" -> throw StepFailed(SetupStep.CLICKER_CONNECTED, StepWords.BUSY)
            else -> throw StepFailed(SetupStep.CLICKER_CONNECTED, e.message ?: StepWords.PAIRING_FAILED)
        }
    }

    private suspend fun <T> callServer(step: SetupStep, block: suspend () -> T): T = try { block() } catch (e: AppApiException) {
        throw StepFailed(step, if (e.code == "busy") StepWords.BUSY else e.message ?: "esp-auto didn't answer. Try again.")
    }

    private suspend fun readStatus(): SetupStatus = try { radio.readStatus() } catch (e: RadioException) {
        throw StepFailed(SetupStep.CLICKER_CONNECTED, e.message ?: StepWords.PAIRING_FAILED)
    }

    private suspend fun sendServer(clickerId: String, token: String, at: String = origin()) {
        try { radio.send(SetupCommand.SetServer(at, clickerId, token)) } catch (e: RadioException) {
            throw StepFailed(SetupStep.CLICKER_ONLINE, e.message ?: StepWords.CANT_REACH)
        }
    }

    /** Waits for the Clicker to be online, then for the server to see it. Rotates the key once if it was refused. */
    private suspend fun online(clickerId: String, fresh: Boolean, rotated: Boolean) {
        var fromNow = fresh
        var didRotate = rotated
        while (true) {
            val s = radio.awaitStatus(timing.onlineMs, includeCurrent = !fromNow) {
                it.server == ServerState.ONLINE || it.server == ServerState.AUTH_FAILED
            }
            when (s?.server) {
                ServerState.ONLINE -> break
                ServerState.AUTH_FAILED -> {
                    if (didRotate) throw StepFailed(SetupStep.CLICKER_ONLINE, "esp-auto didn't accept the Clicker. Try again.")
                    didRotate = true
                    sendServer(clickerId, callServer(SetupStep.CLICKER_ONLINE) { server.bridgeToken() })
                    fromNow = true
                }
                else -> throw StepFailed(SetupStep.CLICKER_ONLINE, StepWords.CANT_REACH)
            }
        }
        val seen = withTimeoutOrNull(timing.serverSeesMs) {
            var r = runCatching { server.status() }.getOrNull()
            while (r == null || r.phoneOnly || !r.bridge.online) {
                delay(timing.pollMs)
                r = runCatching { server.status() }.getOrNull()
            }
            true
        }
        if (seen != true) throw StepFailed(SetupStep.CLICKER_ONLINE, "The Clicker is online, but esp-auto doesn't see it yet. Try again.")
        set(SetupStep.CLICKER_ONLINE, StepState.DONE)
    }

    /** The Wi-Fi step: asks until the Clicker joins (a wrong password asks again, with the reason). */
    private suspend fun wifi() {
        set(SetupStep.CLICKER_WIFI, StepState.ACTIVE)
        var error: String? = null
        var nets: List<WifiNetwork>? = null
        while (true) {
            val list = nets ?: WifiList.tidy(runCatching { radio.scanWifi(timing.wifiScanMs) }.getOrDefault(emptyList())).also { nets = it }
            val ask = WifiAsk(list, WifiList.preselect(list, radio.phoneSsid()), error)
            val a = CompletableDeferred<WifiAnswer>()
            answer = a
            _state.update { it.copy(wifi = ask, joining = null) }
            val reply = try { a.await() } finally { answer = null; _state.update { it.copy(wifi = null) } }
            when (reply) {
                WifiAnswer.Rescan -> { nets = null; continue }
                is WifiAnswer.Join -> {
                    _state.update { it.copy(joining = reply.ssid) }
                    set(SetupStep.CLICKER_WIFI, StepState.ACTIVE)
                    try { radio.send(SetupCommand.SetWifi(reply.ssid, reply.password)) } catch (e: RadioException) {
                        error = e.message ?: WifiList.explain(null)
                        set(SetupStep.CLICKER_WIFI, StepState.FAILED, error)
                        continue
                    } catch (e: SetupValidationException) {
                        error = e.message
                        continue
                    }
                    val s = radio.awaitStatus(timing.wifiJoinMs, includeCurrent = false) {
                        (it.wifi == WifiState.CONNECTED && (it.ssid == null || it.ssid == reply.ssid)) || it.wifi == WifiState.FAILED
                    }
                    _state.update { it.copy(joining = null) }
                    if (s?.wifi == WifiState.CONNECTED) { set(SetupStep.CLICKER_WIFI, StepState.DONE, reply.ssid); return }
                    error = if (s == null) "The Clicker didn't join in ${timing.wifiJoinMs / 1000} seconds. Check the password, and that the network is 2.4 GHz."
                        else WifiList.explain(s.err)
                    set(SetupStep.CLICKER_WIFI, StepState.FAILED, error)
                }
            }
        }
    }

    /**
     * Until the server says the Clicker serves this phone over Bluetooth. If it hasn't after a while, the Clicker
     * probably restarted under this phone's identity (its mode changed): bond that identity once.
     */
    private suspend fun waitHere(c: FoundClicker) {
        _state.update { it.copy(waitingHere = true) }
        var waited = 0L
        var rebonded = false
        while (true) {
            val r = runCatching { server.status() }.getOrNull()
            if (r != null && ClickerCard.connectedHere(r)) break
            if (waited >= timing.hereMs) throw StepFailed(SetupStep.TEST_TAP, StepWords.NOT_HERE)
            if (!rebonded && waited >= timing.rebondAfterMs) {
                rebonded = true
                runCatching { radio.bondForThisPhone(c) }
            }
            delay(timing.pollMs)
            waited += timing.pollMs
        }
        _state.update { it.copy(waitingHere = false) }
    }

    private fun set(step: SetupStep, state: StepState, detail: String? = null) {
        _state.update { s -> s.copy(rows = s.rows.map { if (it.step == step) Row(step, state, detail) else it }) }
        reporter.report(step, state, detail)
    }

    private class StepFailed(val step: SetupStep, val detail: String, val bluetoothOff: Boolean = false, val forgetChoice: Boolean = false) :
        Exception(detail)

    companion object {
        val ATTACH_STEPS = listOf(SetupStep.CLICKER_FOUND, SetupStep.CLICKER_CONNECTED, SetupStep.CLICKER_WIFI,
            SetupStep.CLICKER_ONLINE, SetupStep.TEST_TAP, SetupStep.READY)

        /** Both modes show every step: BLUETOOTH_ONLY marks Wi-Fi and online "Not needed". */
        fun emptyRows(): List<Row> = ATTACH_STEPS.map { Row(it, null, null) }

        /** Plain words for a refused test tap, by the Clicker's ack error. */
        fun explainAck(err: String?): String = when (err) {
            "ble_disconnected" -> "The Clicker isn't connected to this phone over Bluetooth. Keep it close and try again."
            "busy" -> StepWords.BUSY
            "paused" -> "Tasks are paused on the computer. Resume them, then try again."
            "unsupported_in_mode" -> "The Clicker is set up for another phone right now. Tap Use it here, then try again."
            "timeout" -> "The Clicker didn't answer in time. Try again."
            else -> StepWords.TAP_MISSED
        }
    }
}
