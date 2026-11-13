package pb.app.board

import android.content.Context
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import pb.core.setup.ServerState
import pb.core.setup.SetupCommand
import pb.core.setup.SetupMessages
import pb.core.setup.SetupStatus
import pb.core.setup.WifiNetwork
import pb.core.setup.WifiState

/**
 * A simulated board for developing the wizard before the firmware's setup service exists (debug builds only).
 * Wi-Fi password "wrongpass" fails with wrong_password; any other joins.
 */
class FakeBoardLink(ctx: Context) : BoardLink {
    private val prefs = ctx.getSharedPreferences("fake_board", Context.MODE_PRIVATE)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val _found = MutableStateFlow<List<FoundBoard>>(emptyList())
    private val _scanning = MutableStateFlow(false)
    private val _link = MutableStateFlow(LinkState.IDLE)
    private val _status = MutableStateFlow<SetupStatus?>(null)
    private val _networks = MutableStateFlow<List<WifiNetwork>?>(null)
    private val _error = MutableStateFlow<String?>(null)
    override val found = _found.asStateFlow()
    override val scanning = _scanning.asStateFlow()
    override val link = _link.asStateFlow()
    override val status = _status.asStateFlow()
    override val networks = _networks.asStateFlow()
    override val error = _error.asStateFlow()

    private var saved: SetupStatus
        get() = prefs.getString("status", null)?.let { SetupMessages.json.decodeFromString(SetupStatus.serializer(), it) }
            ?: SetupStatus(fw = "0.2.0-sim", mode = "touch", wifi = WifiState.UNSET, server = ServerState.UNSET, bleConnected = true)
        set(v) { prefs.edit().putString("status", SetupMessages.json.encodeToString(SetupStatus.serializer(), v)).apply(); _status.value = v }

    override fun bluetoothOn() = true

    override fun startScan() {
        _scanning.value = true
        scope.launch {
            delay(1200)
            _found.value = listOf(FoundBoard(ADDRESS, "PhoneBridge-SIM1-T", -58, isBonded(ADDRESS)))
        }
    }

    override fun stopScan() { _scanning.value = false }
    override fun isBonded(address: String) = address == ADDRESS && prefs.getBoolean("bonded", false)

    override suspend fun bond(address: String) {
        delay(1500)
        prefs.edit().putBoolean("bonded", true).apply()
        _found.update { l -> l.map { it.copy(bonded = true) } }
    }

    override fun removeBond(address: String): Boolean { prefs.edit().clear().apply(); _status.value = null; return true }

    override fun connect(address: String) {
        if (_link.value == LinkState.READY) return
        _link.value = LinkState.CONNECTING
        scope.launch { delay(700); _status.value = saved; _link.value = LinkState.READY }
    }

    override fun disconnect() { _link.value = LinkState.IDLE }

    override suspend fun send(cmd: SetupCommand) {
        SetupMessages.encode(cmd) // same validation as the real link
        delay(150)
        when (cmd) {
            SetupCommand.ScanWifi -> scope.launch {
                _networks.value = null
                delay(1800)
                _networks.value = listOf(WifiNetwork("HomeNet", -47, true), WifiNetwork("HomeNet-5G", -63, true),
                    WifiNetwork("Neighbour", -77, true), WifiNetwork("Cafe Guest", -84, false))
            }
            is SetupCommand.SetWifi -> scope.launch {
                saved = saved.copy(wifi = WifiState.CONNECTING, ssid = cmd.ssid, err = null)
                delay(2500)
                saved = if (cmd.password == "wrongpass") saved.copy(wifi = WifiState.FAILED, ssid = null, err = "wrong_password")
                    else saved.copy(wifi = WifiState.CONNECTED, ip = "192.168.0.40", rssi = -52)
            }
            is SetupCommand.SetServer -> scope.launch {
                saved = saved.copy(server = ServerState.CONNECTING, err = null)
                delay(2000)
                saved = saved.copy(server = ServerState.ONLINE, rigId = cmd.rigId)
            }
            SetupCommand.Forget -> saved = saved.copy(wifi = WifiState.UNSET, ssid = null, ip = null, rssi = null, server = ServerState.UNSET, rigId = null)
            SetupCommand.Reboot -> Unit
        }
    }

    companion object { const val ADDRESS = "02:00:00:5E:51:01" }
}
