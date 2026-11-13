package pb.app.board

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.ParcelUuid
import android.util.Log
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeout
import pb.core.Backoff
import pb.core.setup.SetupCommand
import pb.core.setup.SetupContract
import pb.core.setup.SetupMessages
import pb.core.setup.SetupStatus
import pb.core.setup.SetupValidationException
import pb.core.setup.WifiNetwork
import java.util.UUID
import kotlin.coroutines.resume

/**
 * GATT client for the board's setup service. One operation at a time (Android's GATT is not re-entrant): each op starts
 * under [ops] and completes from the matching callback. Every characteristic needs an encrypted link, so the board must
 * be bonded first.
 */
@SuppressLint("MissingPermission") // callers check Nearby devices first; SecurityException is caught where it matters
class BleBoardLink(private val ctx: Context) : BoardLink {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val adapter get() = ctx.getSystemService(BluetoothManager::class.java)?.adapter

    private val _found = MutableStateFlow<List<FoundBoard>>(emptyList())
    private val _scanning = MutableStateFlow(false)
    private val _link = MutableStateFlow(LinkState.IDLE)
    private val _status = MutableStateFlow<SetupStatus?>(null)
    private val _networks = MutableStateFlow<List<WifiNetwork>?>(null)
    private val _error = MutableStateFlow<String?>(null)
    override val found = _found.asStateFlow()
    override val scanning = _scanning.asStateFlow()
    override val link = _link.asStateFlow()
    override val status: StateFlow<SetupStatus?> = _status.asStateFlow()
    override val networks: StateFlow<List<WifiNetwork>?> = _networks.asStateFlow()
    override val error = _error.asStateFlow()

    override fun bluetoothOn() = adapter?.isEnabled == true

    // ---- scan ----

    private val scanCb = object : ScanCallback() {
        override fun onScanResult(callbackType: Int, result: ScanResult) = add(result.device, result.rssi)
        override fun onBatchScanResults(results: MutableList<ScanResult>) = results.forEach { add(it.device, it.rssi) }
        override fun onScanFailed(errorCode: Int) { _scanning.value = false; _error.value = "Bluetooth scan failed ($errorCode). Try turning Bluetooth off and on." }
    }

    private fun add(d: BluetoothDevice, rssi: Int?) {
        val name = runCatching { d.name }.getOrNull() ?: "PhoneBridge board"
        val b = FoundBoard(d.address, name, rssi, d.bondState == BluetoothDevice.BOND_BONDED)
        _found.update { list -> (list.filter { it.address != b.address } + b).sortedWith(compareByDescending<FoundBoard> { it.rssi ?: -200 }) }
    }

    override fun startScan() {
        val a = adapter ?: return
        val scanner = a.bluetoothLeScanner ?: return
        // Boards this phone already paired with are candidates even before they show up in the scan.
        _found.value = runCatching { a.bondedDevices.filter { (it.name ?: "").startsWith("PhoneBridge-") } }.getOrDefault(emptyList())
            .map { FoundBoard(it.address, it.name, null, true) }
        val filter = ScanFilter.Builder().setServiceUuid(ParcelUuid(UUID.fromString(SetupContract.SERVICE_UUID))).build()
        val settings = ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build()
        runCatching { scanner.startScan(listOf(filter), settings, scanCb); _scanning.value = true }
            .onFailure { _error.value = "Can't scan for Bluetooth devices: ${it.message}" }
    }

    override fun stopScan() {
        runCatching { adapter?.bluetoothLeScanner?.stopScan(scanCb) }
        _scanning.value = false
    }

    // ---- bond ----

    override fun isBonded(address: String) = runCatching { adapter?.getRemoteDevice(address)?.bondState == BluetoothDevice.BOND_BONDED }.getOrDefault(false)

    override suspend fun bond(address: String) {
        val d = adapter?.getRemoteDevice(address) ?: throw BoardException("Bluetooth is off")
        if (d.bondState == BluetoothDevice.BOND_BONDED) return
        withTimeout(90_000) {
            suspendCancellableCoroutine { cont ->
                val rx = object : BroadcastReceiver() {
                    override fun onReceive(c: Context, i: Intent) {
                        val dev = if (Build.VERSION.SDK_INT >= 33) i.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
                            else @Suppress("DEPRECATION") i.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
                        if (dev?.address != address) return
                        when (i.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, -1)) {
                            BluetoothDevice.BOND_BONDED -> { ctx.unregisterReceiver(this); if (cont.isActive) cont.resume(Unit) }
                            BluetoothDevice.BOND_NONE -> { ctx.unregisterReceiver(this); if (cont.isActive) cont.resumeWith(Result.failure(BoardException("Pairing didn't finish. Try again, and accept the request on the phone."))) }
                        }
                    }
                }
                ctx.registerReceiver(rx, IntentFilter(BluetoothDevice.ACTION_BOND_STATE_CHANGED))
                cont.invokeOnCancellation { runCatching { ctx.unregisterReceiver(rx) } }
                if (!d.createBond()) { runCatching { ctx.unregisterReceiver(rx) }; cont.resumeWith(Result.failure(BoardException("Android didn't start pairing. Is the board nearby and switched on?"))) }
            }
        }
        add(d, null)
    }

    override fun removeBond(address: String): Boolean = runCatching {
        val d = adapter?.getRemoteDevice(address) ?: return false
        d.javaClass.getMethod("removeBond").invoke(d) as Boolean
    }.getOrDefault(false)

    // ---- GATT ----

    private var gatt: BluetoothGatt? = null
    private var target: String? = null
    private var linkJob: Job? = null
    private val ops = Mutex()
    @Volatile private var pending: CompletableDeferred<ByteArray?>? = null
    private val backoff = Backoff()

    override fun connect(address: String) {
        if (target == address && (_link.value == LinkState.READY || _link.value == LinkState.CONNECTING)) return
        disconnect()
        target = address
        open(address)
    }

    private fun open(address: String) {
        Log.i(TAG, "open ${address.takeLast(5)}")
        val d = adapter?.getRemoteDevice(address) ?: run { fail("Bluetooth is off"); return }
        _link.value = LinkState.CONNECTING
        _error.value = null
        gatt = runCatching { d.connectGatt(ctx, false, cb, BluetoothDevice.TRANSPORT_LE) }.getOrElse { fail("Can't connect: ${it.message}"); null }
    }

    override fun disconnect() {
        Log.i(TAG, "disconnect (target=$target)")
        target = null
        linkJob?.cancel()
        pending?.completeExceptionally(BoardException("disconnected"))
        runCatching { gatt?.disconnect(); gatt?.close() }
        gatt = null
        _link.value = LinkState.IDLE
    }

    private fun fail(msg: String) { _error.value = msg; _link.value = LinkState.FAILED }

    private fun retryLater() {
        val addr = target ?: return
        val wait = backoff.next()
        scope.launch { delay(wait); if (target == addr && _link.value != LinkState.READY) open(addr) }
    }

    private val cb = object : BluetoothGattCallback() {
        override fun onConnectionStateChange(g: BluetoothGatt, status: Int, newState: Int) {
            Log.i(TAG, "connection state=$newState status=$status")
            if (newState == BluetoothProfile.STATE_CONNECTED) {
                linkJob = scope.launch { setUp(g) }
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                pending?.completeExceptionally(BoardException("The board disconnected"))
                runCatching { g.close() }
                if (gatt === g) gatt = null
                if (target != null) {
                    _link.value = LinkState.CONNECTING
                    retryLater()
                } else if (_link.value != LinkState.FAILED) _link.value = LinkState.IDLE // keep a failure visible
            }
        }
        override fun onMtuChanged(g: BluetoothGatt, mtu: Int, status: Int) { Log.i(TAG, "mtu=$mtu status=$status"); pending?.complete(null) }
        override fun onServicesDiscovered(g: BluetoothGatt, status: Int) {
            Log.i(TAG, "services status=$status: ${g.services.map { it.uuid.toString().take(8) }}")
            if (status == BluetoothGatt.GATT_SUCCESS) pending?.complete(null) else pending?.completeExceptionally(BoardException("service discovery failed ($status)"))
        }
        override fun onDescriptorWrite(g: BluetoothGatt, d: BluetoothGattDescriptor, status: Int) = done(status, null)
        override fun onCharacteristicWrite(g: BluetoothGatt, c: BluetoothGattCharacteristic, status: Int) = done(status, null)
        override fun onCharacteristicRead(g: BluetoothGatt, c: BluetoothGattCharacteristic, value: ByteArray, status: Int) = done(status, value)
        @Deprecated("API < 33")
        override fun onCharacteristicRead(g: BluetoothGatt, c: BluetoothGattCharacteristic, status: Int) = @Suppress("DEPRECATION") done(status, c.value)
        override fun onCharacteristicChanged(g: BluetoothGatt, c: BluetoothGattCharacteristic, value: ByteArray) = notified(c.uuid, value)
        @Deprecated("API < 33")
        override fun onCharacteristicChanged(g: BluetoothGatt, c: BluetoothGattCharacteristic) = @Suppress("DEPRECATION") notified(c.uuid, c.value)
    }

    private fun done(status: Int, value: ByteArray?) {
        Log.i(TAG, "op done status=$status bytes=${value?.size}")
        val p = pending ?: return
        if (status == BluetoothGatt.GATT_SUCCESS) p.complete(value)
        else if (status == BluetoothGatt.GATT_INSUFFICIENT_AUTHENTICATION || status == BluetoothGatt.GATT_INSUFFICIENT_ENCRYPTION)
            p.completeExceptionally(BoardException("The board needs to be paired with this phone first"))
        else p.completeExceptionally(BoardException("The board rejected the request (GATT $status)"))
    }

    private fun notified(uuid: UUID, value: ByteArray) {
        runCatching {
            when (uuid.toString()) {
                SetupContract.STATUS_UUID -> _status.value = SetupMessages.status(value)
                SetupContract.NETWORKS_UUID -> _networks.value = SetupMessages.networks(value).networks
            }
        }.onFailure { Log.w(TAG, "bad notification on $uuid: ${it.message}") }
    }

    /** Runs one GATT operation and waits for its callback. */
    private suspend fun op(what: String, start: (BluetoothGatt) -> Boolean): ByteArray? = ops.withLock {
        val g = gatt ?: throw BoardException("Not connected to the board")
        Log.i(TAG, "op $what")
        val d = CompletableDeferred<ByteArray?>()
        pending = d
        try {
            if (!start(g)) throw BoardException("Bluetooth is busy ($what). Try again.")
            withTimeout(10_000) { d.await() }
        } finally { pending = null }
    }

    private fun service(g: BluetoothGatt) = g.getService(UUID.fromString(SetupContract.SERVICE_UUID))
    private fun ch(g: BluetoothGatt, uuid: String) = service(g)?.getCharacteristic(UUID.fromString(uuid))

    private suspend fun setUp(g: BluetoothGatt) {
        try {
            op("mtu") { it.requestMtu(SetupContract.MTU) }
            op("discover") { it.discoverServices() }
            if (service(g) == null) {
                // Android caches a bonded device's GATT table; after a firmware update that added the setup service
                // the cache is stale (no Service Changed indication). Drop the cache and discover again.
                val refreshed = runCatching { g.javaClass.getMethod("refresh").invoke(g) as Boolean }.getOrDefault(false)
                Log.i(TAG, "setup service missing; cache refresh=$refreshed, discovering again")
                delay(600)
                op("discover again") { it.discoverServices() }
            }
            if (service(g) == null) {
                target = null
                runCatching { g.disconnect() }
                fail("This board's firmware doesn't have Bluetooth setup yet. Update the board's firmware, then try again.")
                return
            }
            for (uuid in listOf(SetupContract.STATUS_UUID, SetupContract.NETWORKS_UUID)) enableNotify(g, uuid)
            val raw = op("read status") { gg -> ch(gg, SetupContract.STATUS_UUID)?.let { gg.readCharacteristic(it) } ?: false }
            raw?.let { _status.value = SetupMessages.status(it) }
            backoff.reset()
            Log.i(TAG, "link ready: ${_status.value?.wifi}/${_status.value?.server}")
            _link.value = LinkState.READY
        } catch (e: Exception) {
            Log.w(TAG, "setup link failed: ${e.message}")
            _error.value = e.message
            runCatching { g.disconnect() }
        }
    }

    private suspend fun enableNotify(g: BluetoothGatt, uuid: String) {
        val c = ch(g, uuid) ?: throw BoardException("The board's setup service is missing $uuid")
        g.setCharacteristicNotification(c, true)
        val cccd = c.getDescriptor(CCCD) ?: return
        val v = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
        op("notify") { gg ->
            if (Build.VERSION.SDK_INT >= 33) gg.writeDescriptor(cccd, v) == BluetoothStatusCodes.SUCCESS
            else @Suppress("DEPRECATION") run { cccd.value = v; gg.writeDescriptor(cccd) }
        }
    }

    override suspend fun send(cmd: SetupCommand) {
        val bytes = try { SetupMessages.encode(cmd) } catch (e: SetupValidationException) { throw BoardException(e.message ?: "invalid") }
        if (_link.value != LinkState.READY) throw BoardException("Not connected to the board yet")
        op("write ${cmd::class.simpleName}") { g ->
            val c = ch(g, SetupContract.CONTROL_UUID) ?: return@op false
            if (Build.VERSION.SDK_INT >= 33) g.writeCharacteristic(c, bytes, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT) == BluetoothStatusCodes.SUCCESS
            else @Suppress("DEPRECATION") run { c.writeType = BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT; c.value = bytes; g.writeCharacteristic(c) }
        }
        if (cmd is SetupCommand.ScanWifi) _networks.value = null
    }

    private companion object {
        const val TAG = "BoardLink"
        val CCCD: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")
    }
}
