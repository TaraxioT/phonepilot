package pb.app.setup

import android.net.wifi.WifiManager
import android.os.Build
import android.os.SystemClock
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
import pb.app.TreeService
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
import pb.core.FrameSources
import pb.core.setup.BoardHolder
import pb.core.setup.BoardPick
import pb.core.setup.DeviceAck
import pb.core.setup.Facts
import pb.core.setup.RigStatus
import pb.core.setup.ServerState
import pb.core.setup.SetupCommand
import pb.core.setup.Step
import pb.core.setup.WifiList
import pb.core.setup.WifiState
import pb.core.setup.Wizard

sealed interface Screen {
    /** The checklist (or, before pairing, the scan hero; once everything is done, Ready). */
    data object Wizard : Screen
    data object Status : Screen
    data object Settings : Screen
    /** One step on its own, opened from the status screen (change Wi-Fi, permissions, reconnect the cloud, pair). */
    data class Single(val step: Step) : Screen
}

/** The cloud step's progress, shown as a checklist. */
data class CloudProgress(val stage: Stage = Stage.IDLE, val error: String? = null) {
    enum class Stage { IDLE, TOKEN, SENDING, BOARD_CONNECTING, CONFIRMING, DONE }
    val running get() = stage in setOf(Stage.TOKEN, Stage.SENDING, Stage.BOARD_CONNECTING, Stage.CONFIRMING) && error == null
}

/** Taking the shared board from another phone (POST /app/use-board), then waiting for it to connect here. */
data class BoardUse(val stage: Stage = Stage.IDLE, val error: String? = null) {
    enum class Stage { IDLE, ASKING, SWITCHING }
    val running get() = stage != Stage.IDLE
}

/** The board row's own progress. */
enum class BoardSearch { IDLE, BLUETOOTH_OFF, SEARCHING, CHOOSE, NONE_FOUND, PAIRING, FAILED }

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
    /** The checklist's current row: always derived from the facts (Wizard.current), never pressed forward. */
    private val _step = MutableStateFlow(Step.SERVER)
    val step = _step.asStateFlow()
    private val _screen = MutableStateFlow<Screen>(Screen.Wizard)
    val screen = _screen.asStateFlow()
    private val _cloud = MutableStateFlow(CloudProgress())
    val cloud = _cloud.asStateFlow()
    private val _search = MutableStateFlow(BoardSearch.IDLE)
    val search = _search.asStateFlow()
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
            paired = pairing != null,
            requiredPermissions = Permissions.requiredGranted(app),
            optionalPermissions = Permissions.optionalGranted(app, store),
            permissionsAsked = store.permissionsAsked,
            boardChosen = addr != null,
            boardBonded = addr != null && b.isBonded(addr),
            boardElsewhere = holder() is BoardHolder.Other || _use.value.running,
            wifiConnected = s?.wifi == WifiState.CONNECTED,
            cloudOnline = s?.server == ServerState.ONLINE && (simulated || s.rigId == null || s.rigId == pairing?.rigId),
            sharing = RigState.flow.value.capturing,
            a11yScreenshots = FrameSources.a11yScreenshots(Build.VERSION.SDK_INT, TreeService.instance != null),
            testTapPassed = store.testTapPassed,
            testTapSkipped = store.testTapSkipped,
        )
        val now = Wizard.current(_facts.value)
        if (now != _step.value) { _step.value = now; claimed.clear(); message.value = null }
        if (_screen.value == Screen.Wizard && now != entered) enter(now)
        if (now == Step.BOARD && _search.value == BoardSearch.BLUETOOTH_OFF && b.bluetoothOn() && _screen.value == Screen.Wizard) searchBoards()
    }

    private val claimed = mutableSetOf<Step>()
    /**
     * True once per visit to [step]: for things the UI starts by itself when a row becomes current (the screen-sharing
     * consent, the test tap), so they don't repeat on every recomposition or after the user declined.
     */
    fun claim(step: Step): Boolean = _step.value == step && _screen.value == Screen.Wizard && claimed.add(step)

    /** What the controller starts by itself when a row becomes current. */
    private var entered: Step? = null
    private fun enter(step: Step) {
        entered = step
        when (step) {
            Step.BOARD -> {
                // Another phone holds the board (it runs as that phone's mouse, under another Bluetooth name): offer to
                // take it instead of searching. Entered again once that changes.
                if (_facts.value.boardElsewhere) { entered = null; return }
                val addr = store.boardAddress
                if (addr != null && !autoBondTried) { autoBondTried = true; pair() }
                else if (addr == null) searchBoards()
            }
            Step.WIFI -> ensureLink()
            Step.CLOUD -> { ensureLink(); if (!_cloud.value.running) connectCloud() }
            Step.READY -> store.setupComplete = true
            else -> Unit
        }
    }
    private var autoBondTried = false

    fun back(): Boolean = when (_screen.value) {
        Screen.Settings, is Screen.Single -> { openStatus(); true }
        Screen.Wizard -> if (store.setupComplete) { openStatus(); true } else false
        Screen.Status -> false
    }

    fun openSingle(s: Step) { message.value = null; _screen.value = Screen.Single(s) }
    fun openSettings() { _screen.value = Screen.Settings }
    fun openStatus() { message.value = null; _screen.value = Screen.Status }

    /** A fresh launch (not a recreation): finished setups open on Status; Ready shows only right after setup. */
    fun onLaunch() {
        if (store.setupComplete && _screen.value == Screen.Wizard) _screen.value = Screen.Status
    }

    fun runSetupAgain() {
        store.setupComplete = false
        store.testTapPassed = false
        store.testTapSkipped = false
        autoBondTried = false
        _cloud.value = CloudProgress()
        claimed.clear()
        entered = null
        _screen.value = Screen.Wizard
        refresh()
    }

    // ---- permissions ----

    /** The chain for one "Allow" press. Optional rows are asked only on the first press. */
    fun permissionChain() = Permissions.chain(app, store, optional = !store.permissionsAsked)

    fun permissionsAsked() { store.permissionsAsked = true; refresh() }

    // ---- board ----

    private var searchJob: Job? = null

    /** Scans; one board after a few seconds is picked and paired by itself, several make the user choose. */
    fun searchBoards() {
        if (searchJob?.isActive == true) return
        message.value = null
        val b = _board.value
        if (!b.bluetoothOn()) { _search.value = BoardSearch.BLUETOOTH_OFF; return }
        _search.value = BoardSearch.SEARCHING
        searchJob = scope.launch {
            b.startScan()
            val t0 = SystemClock.elapsedRealtime()
            while (true) {
                val elapsed = SystemClock.elapsedRealtime() - t0
                when (val d = BoardPick.decide(b.found.value, { it.bonded }, elapsed)) {
                    is BoardPick.Decision.Pick -> { b.stopScan(); chooseAndPair(d.board); return@launch }
                    // Keep scanning so late boards still show up in the list; stopped when one is chosen.
                    BoardPick.Decision.Choose -> { _search.value = BoardSearch.CHOOSE; return@launch }
                    BoardPick.Decision.Wait -> if (elapsed > SEARCH_MS) { b.stopScan(); _search.value = BoardSearch.NONE_FOUND; return@launch }
                }
                delay(400)
            }
        }
    }

    fun searchAgain() { searchJob?.cancel(); _board.value.stopScan(); searchBoards() }

    fun choose(fb: FoundBoard) {
        searchJob?.cancel()
        _board.value.stopScan()
        chooseAndPair(fb)
    }

    private fun chooseAndPair(fb: FoundBoard) {
        store.boardAddress = fb.address
        store.boardName = fb.name
        refresh()
        pair()
    }

    /** Bonds with the chosen board: Android's pairing dialog is the user's only tap. */
    fun pair() {
        _search.value = BoardSearch.PAIRING
        launchBusy("pair", onError = { _search.value = BoardSearch.FAILED }) {
            val addr = store.boardAddress ?: throw BoardException("Choose a board first")
            _board.value.bond(addr)
            refresh()
            ensureLink()
            _search.value = BoardSearch.IDLE
        }
    }

    /** Drops the chosen (unbonded) board and looks again. */
    fun chooseAnother() {
        store.boardAddress = null; store.boardName = null
        refresh()
        searchAgain()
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

    /**
     * The Wi-Fi network this phone is on, when Android tells apps without new permissions (Android 10–11 with the
     * location permission the Nearby row already asked for). Null otherwise: the strongest network is offered instead.
     */
    fun phoneSsid(): String? = runCatching {
        @Suppress("DEPRECATION")
        WifiList.phoneSsid(app.getSystemService(WifiManager::class.java)?.connectionInfo?.ssid)
    }.getOrNull()

    fun forgetBoard() = launchBusy("forget") {
        val b = _board.value
        if (b.link.value == LinkState.READY) runCatching { b.send(SetupCommand.Forget) }
        val addr = store.boardAddress
        b.disconnect()
        val unbonded = addr != null && b.removeBond(addr)
        store.boardAddress = null; store.boardName = null; store.testTapPassed = false; store.testTapSkipped = false; store.setupComplete = false
        autoBondTried = false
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
        if (_cloud.value.running) return
        _cloud.value = CloudProgress(CloudProgress.Stage.TOKEN)
        scope.launch {
            val p = app.pairing.load()
            try {
                if (p == null) throw AppApiException("not_paired", "Connect this phone to your server first")
                awaitLink()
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
                onRig(r)
                val other = BoardHolder.of(r) as? BoardHolder.Other
                // `phone` is the active phone, which may be the other one; this phone's own entry is in `phones`.
                val meOnline = BoardHolder.me(r)?.online ?: r.phone.online
                Log.i(TAG, "server status: rig=${r.rigId} bridge.online=${r.bridge.online} mode=${r.bridge.mode} phone.online=$meOnline " +
                    "holder=${BoardHolder.of(r)} paused=${r.paused}")
                ServerCheck(true, listOf(
                    if (meOnline) "this phone online" else "this phone offline",
                    when {
                        other != null -> "board on ${other.name}"
                        r.bridge.online -> "board online"
                        else -> "board offline"
                    },
                ).joinToString(" · ") + if (r.paused) " · paused" else "", r.bridge.online)
            } catch (e: Exception) {
                Log.i(TAG, "server status failed: ${e.message}")
                ServerCheck(false, e.message ?: e.toString())
            }
        }
    }

    // ---- the shared board (one board, several phones; contracts/src/setup.ts useBoard) ----

    private val _rig = MutableStateFlow<RigStatus?>(null)
    /** The last GET /app/status (or use-board) answer. */
    val rig = _rig.asStateFlow()
    private val _use = MutableStateFlow(BoardUse())
    val use = _use.asStateFlow()

    /** Who holds the board, by the last server answer (Unknown before one, or from an older server). */
    fun holder(): BoardHolder = _rig.value?.let(BoardHolder::of) ?: BoardHolder.Unknown

    private fun onRig(r: RigStatus) {
        val was = holder()
        _rig.value = r
        if (holder() != was) refresh()
    }

    /**
     * Takes the board from the phone that holds it: the board restarts as a touch screen under its `-T` Bluetooth
     * identity, which this phone is already bonded with and reconnects to by itself. Then waits until the server says
     * this phone is active and the board is connected in touch mode.
     */
    fun useBoardHere() {
        if (_use.value.running) return
        message.value = null
        _use.value = BoardUse(BoardUse.Stage.ASKING)
        refresh()
        scope.launch {
            try {
                var r = api.useBoard()
                Log.i(TAG, "use-board: holder=${BoardHolder.of(r)} mode=${r.bridge.mode}")
                _rig.value = r
                _use.value = BoardUse(BoardUse.Stage.SWITCHING)
                val here = withTimeoutOrNull(SWITCH_MS) {
                    while (!(BoardHolder.connectedHere(r) || (simulated && BoardHolder.of(r) == BoardHolder.ThisPhone))) {
                        delay(2_000)
                        ensureLink()
                        runCatching { api.status() }.onSuccess { r = it; _rig.value = it }
                    }
                    true
                }
                _use.value = BoardUse()
                if (here == null) message.value = "The board is set to this phone but hasn't connected yet. " +
                    "It connects by itself once it's powered and near this phone."
                Log.i(TAG, "use-board: connected here=${here == true}")
            } catch (e: Exception) {
                Log.i(TAG, "use-board failed: ${e.message}")
                _use.value = BoardUse(error = e.message ?: e.toString())
            }
            refresh()
            checkServer()
        }
    }

    // ---- test tap ----

    suspend fun sendTestTap(x: Double, y: Double): DeviceAck = api.testTap(x, y)

    fun testTapPassed() { store.testTapPassed = true; refresh() }
    fun skipTestTap() { store.testTapSkipped = true; refresh() }

    // ---- misc ----

    fun onPermissionsChanged() = refresh()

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

    private fun launchBusy(what: String, onError: () -> Unit = {}, block: suspend () -> Unit) = scope.launch {
        _busy.value = what
        message.value = null
        try { block() } catch (e: Exception) { message.value = e.message ?: e.toString(); onError() } finally { _busy.value = null }
    }

    // Last, so every property above is initialized first.
    init {
        _screen.value = if (store.setupComplete) Screen.Status else Screen.Wizard
        refresh()
        watchBoard()
        scope.launch { RigState.flow.collect { refresh() } }
    }

    companion object {
        /** The built-in website (app/build.gradle.kts websiteHost): pairing links from it need no confirmation. */
        const val DEFAULT_WEBSITE = "https://${BuildConfig.WEBSITE_HOST}"
        private const val SEARCH_MS = 30_000L
        /** The board restarts in the new mode and the phone reconnects over Bluetooth: usually 10–20 s. */
        private const val SWITCH_MS = 90_000L
        private const val TAG = "Setup"
    }
}
