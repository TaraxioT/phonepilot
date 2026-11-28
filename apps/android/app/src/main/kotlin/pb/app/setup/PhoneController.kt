package pb.app.setup

import android.os.Build
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import pb.app.BuildConfig
import pb.app.CaptureService
import pb.app.PhoneBridgeApp
import pb.app.PhoneState
import pb.app.TreeService
import pb.app.api.AppApi
import pb.app.clicker.BleClickerRadio
import pb.app.ui.TapTarget
import pb.core.FrameSources
import pb.core.PairingPayload
import pb.core.setup.AiActivity
import pb.core.setup.AppApiException
import pb.core.setup.AttachFlow
import pb.core.setup.ClickerCard
import pb.core.setup.PhoneSetup
import pb.core.setup.ProgressReporter
import pb.core.setup.RigStatus
import pb.core.setup.UseHere

/** Where the app is. Link → Setup (first time) → Home; Attach is pushed over Home. */
enum class Route { LINK, SETUP, HOME, ATTACH }

/** "Use it here" in progress, or its outcome in words. */
data class UseState(val running: Boolean = false, val text: String? = null, val failed: Boolean = false)

/**
 * Process-wide state of PhoneBridge: the phone's link, its own setup (linked → screen → permissions, reported to the
 * computer as it changes), the Clicker from GET /app/status, what the AI is doing (GET /app/activity), and the attach
 * flow. The UI only renders these flows and calls these methods.
 */
class PhoneController(private val app: PhoneBridgeApp) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    val store = SetupStore(app)
    val api = AppApi({ app.pairing.load() }, onRemoved = { scope.launch { onRemoved() } })
    private val reporter = ProgressReporter(scope, { api.setupProgress(it) }, onError = { r, e -> Log.i(TAG, "report ${r.step} ${r.state} failed: ${e.message}") })
    private val radio by lazy { BleClickerRadio(app) }

    val attach by lazy {
        AttachFlow(scope, radio, api, TapTarget, reporter, phoneId = { app.pairing.load()?.phoneId },
            origin = { app.pairing.load()?.origin ?: DEFAULT_WEBSITE })
    }

    private val _link = MutableStateFlow(app.pairing.load())
    val link: StateFlow<PairingPayload?> = _link.asStateFlow()
    private val _removed = MutableStateFlow(store.removed)
    val removed: StateFlow<Boolean> = _removed.asStateFlow()
    private val _facts = MutableStateFlow(PhoneSetup.Facts())
    val facts: StateFlow<PhoneSetup.Facts> = _facts.asStateFlow()
    private val _status = MutableStateFlow<RigStatus?>(null)
    /** The last GET /app/status: the phone's hub, its Clicker and every phone attached to it. */
    val status: StateFlow<RigStatus?> = _status.asStateFlow()
    private val _statusError = MutableStateFlow<String?>(null)
    val statusError: StateFlow<String?> = _statusError.asStateFlow()
    private val _activity = MutableStateFlow(AiActivity.IDLE)
    val activity: StateFlow<AiActivity> = _activity.asStateFlow()
    private val _route = MutableStateFlow(Route.LINK)
    val route: StateFlow<Route> = _route.asStateFlow()
    private val _use = MutableStateFlow(UseState())
    val use: StateFlow<UseState> = _use.asStateFlow()
    private val _busy = MutableStateFlow(false)
    /** Detach in progress. */
    val busy: StateFlow<Boolean> = _busy.asStateFlow()
    /** One line of news for Home (detached, linked), shown once. */
    val notice = MutableStateFlow<String?>(null)

    /** Bumped on every refresh, so rows that read the system directly recompose. */
    val ticks = MutableStateFlow(0)
    private var statusTried = false

    // ---- facts, routes and reports ----

    fun refresh() {
        ticks.value++
        val p = app.pairing.load()
        _link.value = p
        val required = Permissions.requiredGranted(app)
        val f = PhoneSetup.Facts(
            linked = p != null,
            screen = screenVisible(),
            permissions = required && (store.permissionsAsked || Permissions.optionalGranted(app, store)),
            permissionsRefused = store.permissionsAsked && !required,
            phoneName = _status.value?.let(ClickerCard::me)?.name?.takeIf { it.isNotBlank() },
        )
        _facts.value = f
        if (p != null && statusTried) reporter.reportAll(PhoneSetup.states(f))
        if (p != null && PhoneSetup.complete(f)) store.phoneSetupDone = true
        _route.value = when {
            p == null -> Route.LINK
            _route.value == Route.ATTACH -> Route.ATTACH
            !store.phoneSetupDone -> Route.SETUP
            else -> Route.HOME
        }
    }

    /** The AI can see the screen: accessibility screenshots (Android 11+), or screen sharing. */
    fun screenVisible() = FrameSources.a11yScreenshots(Build.VERSION.SDK_INT, TreeService.instance != null) || PhoneState.flow.value.capturing

    /** Android 10 has no accessibility screenshots: the screen step is screen sharing there. */
    val needsScreenSharing: Boolean get() = Build.VERSION.SDK_INT < 30

    fun permissionChain() = Permissions.chain(app, store, optional = !store.permissionsAsked)
    fun permissionsAsked() { store.permissionsAsked = true; refresh() }

    // ---- linking ----

    /** Links this phone (the link was checked by PairingTrust in the activity). */
    fun linkWith(p: PairingPayload) {
        app.pairing.save(p)
        store.removed = false
        _removed.value = false
        reporter.reset()
        statusTried = false
        _status.value = null
        _activity.value = AiActivity.IDLE
        store.phoneSetupDone = false
        CaptureService.reconnect(app)
        refresh()
        scope.launch { loadStatus() }
    }

    /** Unlink this phone (Details → Unlink). It stays on the computer until removed there. */
    fun unlink() {
        attach.cancel()
        CaptureService.stop(app)
        app.pairing.clear()
        store.phoneSetupDone = false
        _status.value = null
        _activity.value = AiActivity.IDLE
        _route.value = Route.LINK
        refresh()
    }

    /** The computer removed this phone (socket 4004, or the token was refused). */
    fun onRemoved() {
        if (app.pairing.load() == null) return
        Log.i(TAG, "phone removed on the computer")
        store.removed = true
        _removed.value = true
        unlink()
    }

    /** The phone moved to another hub (Clicker attached, moved or detached on the computer): reload. */
    fun onMoved() { scope.launch { loadStatus() } }

    // ---- status and activity ----

    suspend fun loadStatus() {
        if (app.pairing.load() == null) return
        try {
            val r = api.status()
            _status.value = r
            _statusError.value = null
            r.you?.let { app.pairing.savePhoneId(it) }
            // A "hasn't connected yet" line from Use it here goes away once the Clicker is connected here.
            if (!_use.value.running && _use.value.text != null && ClickerCard.connectedHere(r)) _use.value = UseState()
        } catch (e: AppApiException) {
            if (e.code != "unauthorized") _statusError.value = e.message
        } finally {
            statusTried = true
            refresh()
        }
    }

    private suspend fun loadActivity() {
        runCatching { api.activity() }.onSuccess { _activity.value = AiActivity.of(it, System.currentTimeMillis()) }
    }

    /**
     * The Clicker every 5 s, what the AI is doing every 2 s, until cancelled. Home runs it only while it is shown and
     * PhoneBridge is started (repeatOnLifecycle STARTED), so it stops while other apps are on screen.
     */
    suspend fun watchHome() = coroutineScope {
        launch { while (true) { loadStatus(); delay(STATUS_MS) } }
        launch { while (true) { loadActivity(); delay(ACTIVITY_MS) } }
    }

    // ---- the Clicker ----

    /** Attach Clicker from this phone, or (attach started on the computer, or Reconnect) the Bluetooth part only. */
    fun startAttach(bluetoothOnly: Boolean = false) {
        val expected = _status.value?.clicker?.id?.takeIf { bluetoothOnly }
        _route.value = Route.ATTACH
        attach.start(if (bluetoothOnly) AttachFlow.Mode.BLUETOOTH_ONLY else AttachFlow.Mode.FROM_PHONE, expected)
    }

    /** Back from the attach screen: a run still going stops there. */
    fun leaveAttach() {
        if (!attach.state.value.finished) attach.cancel()
        _route.value = if (store.phoneSetupDone) Route.HOME else Route.SETUP
        scope.launch { loadStatus() }
    }

    fun useHere() {
        if (_use.value.running) return
        _use.value = UseState(running = true)
        scope.launch {
            _use.value = when (val r = UseHere.run(api, onStatus = { _status.value = it })) {
                is UseHere.Result.Connected -> UseState()
                is UseHere.Result.Waiting -> UseState(text = r.text)
                is UseHere.Result.Refused -> UseState(text = r.text, failed = true)
            }
            loadStatus()
        }
    }

    fun detach() {
        if (_busy.value) return
        _busy.value = true
        scope.launch {
            try {
                _status.value = api.detach()
                notice.value = "Phonepilot Keyboard detached. It stays paired with this phone, so attaching it again is quick."
            } catch (e: AppApiException) {
                notice.value = e.message
            } finally {
                _busy.value = false
                loadStatus()
            }
        }
    }

    /** Where tasks are given: the server this phone is linked to. */
    fun website(): String = app.pairing.load()?.origin?.takeIf { it.startsWith("https://") } ?: DEFAULT_WEBSITE

    init {
        if (store.removed && app.pairing.load() == null) _removed.value = true
        refresh()
        // Screen sharing, the accessibility service and the socket change the facts; frame counts don't.
        scope.launch {
            PhoneState.flow.map { Triple(it.capturing, it.a11y, it.hub) }.distinctUntilChanged().collect { (_, _, hub) ->
                if (hub == PhoneState.Hub.REMOVED) onRemoved() else refresh()
            }
        }
        if (app.pairing.load() != null) scope.launch { loadStatus() }
    }

    companion object {
        /** The built-in website (app/build.gradle.kts websiteHost): its links link without asking. */
        const val DEFAULT_WEBSITE = "https://${BuildConfig.WEBSITE_HOST}"
        private const val STATUS_MS = 5_000L
        private const val ACTIVITY_MS = 2_000L
        private const val TAG = "Phone"
    }
}
