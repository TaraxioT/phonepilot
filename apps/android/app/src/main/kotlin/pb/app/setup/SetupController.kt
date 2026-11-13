package pb.app.setup

import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import pb.app.BuildConfig
import pb.app.PhoneBridgeApp
import pb.app.RigState
import pb.app.api.AppApi
import pb.app.api.AppApiException
import pb.app.api.FakeAppApi
import pb.app.api.HttpAppApi
import pb.app.board.BleBoardLink
import pb.app.board.BoardException
import pb.app.board.BoardLink
import pb.app.board.FakeBoardLink
import pb.app.board.FoundBoard
import pb.app.board.LinkState
import pb.core.setup.DeviceAck
import pb.core.setup.Facts
import pb.core.setup.ServerState
import pb.core.setup.SetupCommand
import pb.core.setup.Step
import pb.core.setup.WifiList
import pb.core.setup.WifiState
import pb.core.setup.Wizard

sealed interface Screen {
    data object Wizard : Screen
    data object Status : Screen
    data object Settings : Screen
    /** One wizard step on its own, opened from the status screen (change Wi-Fi, permissions, reconnect the cloud). */
    data class Single(val step: Step) : Screen
}

/** The cloud step's progress, shown as a checklist. */
data class CloudProgress(val stage: Stage = Stage.IDLE, val error: String? = null) {
    enum class Stage { IDLE, TOKEN, SENDING, BOARD_CONNECTING, CONFIRMING, DONE }
}

/** Process-wide setup state. The UI only renders it and calls these methods. */
class SetupController(private val app: PhoneBridgeApp) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    val store = SetupStore(app)

    val simulated: Boolean get() = BuildConfig.DEBUG && store.simulate
    private val realBoard by lazy { BleBoardLink(app) }
    private val fakeBoard by lazy { FakeBoardLink(app) }
    private val realApi by lazy { HttpAppApi { app.pairing.load() } }
    private val fakeApi by lazy { FakeAppApi { fakeBoard.status.value?.server == ServerState.ONLINE } }
    private val _board = MutableStateFlow<BoardLink>(if (simulated) fakeBoard else realBoard)
    val board: StateFlow<BoardLink> = _board.asStateFlow()
    val api: AppApi get() = if (simulated) fakeApi else realApi

    private val _facts = MutableStateFlow(Facts())
    val facts = _facts.asStateFlow()
    private val _step = MutableStateFlow(Step.WELCOME)
    val step = _step.asStateFlow()
    private val _screen = MutableStateFlow<Screen>(Screen.Wizard)
    val screen = _screen.asStateFlow()
    private val _cloud = MutableStateFlow(CloudProgress())
    val cloud = _cloud.asStateFlow()
    private val _busy = MutableStateFlow<String?>(null)
    /** A one-line error for the current screen. */
    val message = MutableStateFlow<String?>(null)

    private var watch: Job? = null


    private fun watchBoard() {
        watch?.cancel()
        val b = _board.value
        watch = scope.launch { merge(b.status, b.link).collect { refresh() } }
    }

    // ---- facts and navigation ----

    /** Bumped on every refresh, so screens that read the system directly (permission rows) recompose. */
    val ticks = MutableStateFlow(0)

    fun pairing() = app.pairing.load()

    fun refresh() {
        ticks.value++
        val b = _board.value
        val s = b.status.value
        val addr = store.boardAddress
        val pairing = app.pairing.load()
        _facts.value = Facts(
            welcomeSeen = store.welcomeSeen,
            paired = pairing != null,
            requiredPermissions = Permissions.requiredGranted(app),
            permissionsReviewed = store.permissionsReviewed,
            boardChosen = addr != null,
            boardBonded = addr != null && b.isBonded(addr),
            wifiConnected = s?.wifi == WifiState.CONNECTED,
            cloudOnline = s?.server == ServerState.ONLINE && (simulated || s.rigId == null || s.rigId == pairing?.rigId),
            sharing = RigState.flow.value.capturing,
            testTapPassed = store.testTapPassed,
        )
        autoAdvance()
    }

    private var advancing: Job? = null
    /** Done steps move on by themselves after a short pause, so the user sees the tick. */
    private fun autoAdvance() {
        if (_screen.value != Screen.Wizard) return
        val now = _step.value
        if (Wizard.auto(now, _facts.value) == now || advancing?.isActive == true) return
        advancing = scope.launch {
            delay(900)
            if (_screen.value == Screen.Wizard && _step.value == now) go(Wizard.auto(now, _facts.value))
        }
    }

    private fun go(s: Step) { message.value = null; _step.value = s; autoAdvance() }

    fun continueFrom(s: Step) {
        when (s) {
            Step.WELCOME -> store.welcomeSeen = true
            Step.PERMISSIONS -> store.permissionsReviewed = true
            Step.READY -> { finish(); return }
            else -> Unit
        }
        refresh()
        go(Wizard.next(s, _facts.value))
    }

    fun back(): Boolean = when (_screen.value) {
        Screen.Wizard -> {
            val prev = Wizard.back(_step.value)
            when {
                prev != null -> { message.value = null; _step.value = prev; true }
                store.setupComplete -> { _screen.value = Screen.Status; true }
                else -> false
            }
        }
        Screen.Settings, is Screen.Single -> { _screen.value = Screen.Status; true }
        Screen.Status -> false
    }

    fun openWizardAt(s: Step) { message.value = null; _step.value = s; _screen.value = Screen.Wizard }
    fun openSingle(s: Step) { message.value = null; _screen.value = Screen.Single(s) }
    fun openSettings() { _screen.value = Screen.Settings }
    fun openStatus() { message.value = null; _screen.value = Screen.Status }

    fun runSetupAgain() {
        store.setupComplete = false
        store.testTapPassed = false
        refresh()
        openWizardAt(Step.WELCOME)
    }

    private fun finish() {
        store.setupComplete = true
        _screen.value = Screen.Status
    }

    // ---- board ----

    fun startScan() { message.value = null; _board.value.startScan() }
    fun stopScan() = _board.value.stopScan()

    fun choose(b: FoundBoard) {
        _board.value.stopScan()
        store.boardAddress = b.address
        store.boardName = b.name
        refresh()
        if (_facts.value.boardBonded) ensureLink()
        if (_screen.value == Screen.Wizard) go(if (_facts.value.boardBonded) Wizard.next(Step.PAIR, _facts.value) else Step.PAIR)
    }

    fun pair() = launchBusy("pair") {
        val addr = store.boardAddress ?: throw BoardException("Choose a board first")
        _board.value.bond(addr)
        refresh()
        ensureLink()
    }

    /** Connects to the chosen, bonded board's setup service if it isn't already. */
    fun ensureLink() {
        val addr = store.boardAddress ?: return
        if (!_facts.value.requiredPermissions && !simulated) return
        val b = _board.value
        if (b.isBonded(addr) && b.link.value != LinkState.READY && b.link.value != LinkState.CONNECTING) b.connect(addr)
    }

    fun retryLink() { _board.value.disconnect(); ensureLink() }

    fun scanWifi() = launchBusy("scan") { awaitLink(); _board.value.send(SetupCommand.ScanWifi) }

    fun joinWifi(ssid: String, password: String) = launchBusy("join") { awaitLink(); _board.value.send(SetupCommand.SetWifi(ssid, password)) }

    fun forgetBoard() = launchBusy("forget") {
        val b = _board.value
        if (b.link.value == LinkState.READY) runCatching { b.send(SetupCommand.Forget) }
        val addr = store.boardAddress
        b.disconnect()
        val unbonded = addr != null && b.removeBond(addr)
        store.boardAddress = null; store.boardName = null; store.testTapPassed = false; store.setupComplete = false
        refresh()
        message.value = if (unbonded || addr == null) "Board forgotten" else "Board forgotten. Also remove it in Bluetooth settings."
    }

    private suspend fun awaitLink() {
        ensureLink()
        val b = _board.value
        val ok = withTimeoutOrNull(20_000) { b.link.first { it == LinkState.READY || it == LinkState.FAILED } }
        if (ok != LinkState.READY) throw BoardException(b.error.value ?: "Can't reach the board over Bluetooth. Is it switched on and nearby?")
    }

    // ---- cloud ----

    /** POST /app/bridge-token → set_server → wait for the board to come online → GET /app/status. */
    fun connectCloud() {
        if (_cloud.value.stage in setOf(CloudProgress.Stage.TOKEN, CloudProgress.Stage.SENDING, CloudProgress.Stage.BOARD_CONNECTING, CloudProgress.Stage.CONFIRMING)) return
        scope.launch {
            val p = app.pairing.load()
            try {
                if (p == null) throw AppApiException("not_paired", "Connect this phone to your server first")
                awaitLink()
                _cloud.value = CloudProgress(CloudProgress.Stage.TOKEN)
                val token = api.bridgeToken()
                _cloud.value = CloudProgress(CloudProgress.Stage.SENDING)
                val origin = if (simulated) website() else p.origin
                _board.value.send(SetupCommand.SetServer(origin, p.rigId, token))
                _cloud.value = CloudProgress(CloudProgress.Stage.BOARD_CONNECTING)
                val s = withTimeoutOrNull(45_000) {
                    _board.value.status.first { it != null && it.server != ServerState.CONNECTING && it.server != ServerState.UNSET }
                }
                when (s?.server) {
                    ServerState.ONLINE -> Unit
                    ServerState.AUTH_FAILED -> throw BoardException("The server rejected the board's key. Try again.")
                    ServerState.UNREACHABLE -> throw BoardException("The board can't reach the server: ${WifiList.explain(s.err)}")
                    else -> throw BoardException("The board didn't come online within 45 seconds")
                }
                _cloud.value = CloudProgress(CloudProgress.Stage.CONFIRMING)
                val rig = withTimeoutOrNull(15_000) {
                    var r = api.status()
                    while (!r.bridge.online) { delay(1500); r = api.status() }
                    r
                } ?: throw AppApiException("bridge_offline", "The board says it's online, but the server doesn't see it yet")
                Log.i(TAG, "cloud: bridge online fw=${rig.bridge.fw}")
                _cloud.value = CloudProgress(CloudProgress.Stage.DONE)
                refresh()
            } catch (e: Exception) {
                _cloud.value = CloudProgress(_cloud.value.stage, e.message ?: e.toString())
            }
        }
    }

    // ---- server check (GET /app/status; never rotates anything) ----

    /** What the server says about this rig, or why it couldn't be asked. */
    data class ServerCheck(val ok: Boolean, val text: String, val boardOnline: Boolean = false)
    private val _server = MutableStateFlow<ServerCheck?>(null)
    val server = _server.asStateFlow()

    fun checkServer() {
        if (app.pairing.load() == null) { _server.value = ServerCheck(false, "Not connected to a server"); return }
        scope.launch {
            _server.value = try {
                val r = api.status()
                Log.i(TAG, "server status: rig=${r.rigId} bridge.online=${r.bridge.online} phone.online=${r.phone.online} paused=${r.paused}")
                ServerCheck(true, listOf(
                    if (r.phone.online) "this phone online" else "this phone offline",
                    if (r.bridge.online) "board online" else "board offline",
                ).joinToString(" · ") + if (r.paused) " · paused" else "", r.bridge.online)
            } catch (e: Exception) {
                Log.i(TAG, "server status failed: ${e.message}")
                ServerCheck(false, e.message ?: e.toString())
            }
        }
    }

    // ---- test tap ----

    suspend fun sendTestTap(x: Double, y: Double): DeviceAck = api.testTap(x, y)

    fun testTapPassed() { store.testTapPassed = true; refresh() }

    // ---- misc ----

    fun onPermissionsChanged() = refresh()
    fun backgroundPowerOpened() { store.backgroundPowerOpened = true; refresh() }

    fun setSimulated(on: Boolean) {
        if (!BuildConfig.DEBUG) return
        _board.value.disconnect()
        store.simulate = on
        _board.value = if (on) fakeBoard else realBoard
        _cloud.value = CloudProgress()
        watchBoard()
        refresh()
    }

    /** Where tasks are given: the server the phone is paired with, or the default deployment. */
    fun website(): String = app.pairing.load()?.origin?.takeIf { it.startsWith("https://") } ?: DEFAULT_WEBSITE

    val busy: StateFlow<String?> = _busy.asStateFlow()

    private fun launchBusy(what: String, block: suspend () -> Unit) = scope.launch {
        _busy.value = what
        message.value = null
        try { block() } catch (e: Exception) { message.value = e.message ?: e.toString() } finally { _busy.value = null }
    }

    // Last, so every property above is initialized first.
    init {
        refresh()
        _screen.value = if (store.setupComplete) Screen.Status else Screen.Wizard
        _step.value = Wizard.resume(_facts.value)
        watchBoard()
        scope.launch { RigState.flow.collect { refresh() } }
    }

    companion object {
        const val DEFAULT_WEBSITE = "https://esp-auto.mathew.workers.dev"
        private const val TAG = "Setup"
    }
}
