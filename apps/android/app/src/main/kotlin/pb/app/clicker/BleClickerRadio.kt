package pb.app.clicker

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
import android.net.wifi.WifiManager
import android.os.Build
import android.os.ParcelUuid
import android.os.SystemClock
import android.util.Log
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import pb.core.BleName
import pb.core.setup.ClickerRadio
import pb.core.setup.FoundClicker
import pb.core.setup.RadioException
import pb.core.setup.SetupCommand
import pb.core.setup.SetupContract
import pb.core.setup.SetupMessages
import pb.core.setup.SetupStatus
import pb.core.setup.StepWords
import pb.core.setup.WifiList
import pb.core.setup.WifiNetwork
import java.util.UUID
import kotlin.coroutines.resume

/**
 * The Clicker's Bluetooth setup service over Android's GATT (contracts/src/setup.ts), for [pb.core.setup.AttachFlow].
 * One GATT operation at a time (Android's GATT is not re-entrant): each starts under [ops] and completes from the
 * matching callback. Every characteristic needs an encrypted link, so the Clicker is bonded first (the system prompt).
 */
@SuppressLint("MissingPermission") // the attach screen asks for Nearby devices first; SecurityException becomes a RadioException
class BleClickerRadio(private val ctx: Context) : ClickerRadio {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val adapter get() = ctx.getSystemService(BluetoothManager::class.java)?.adapter

    private val current = MutableStateFlow<SetupStatus?>(null)
    private val notes = MutableSharedFlow<SetupStatus>(extraBufferCapacity = 32)
    private val networks = MutableStateFlow<List<WifiNetwork>?>(null)

    override fun bluetoothOn() = adapter?.isEnabled == true

    // ---- scan ----

    override suspend fun scan(timeoutMs: Long, exclude: Set<String>): List<FoundClicker> = withContext(Dispatchers.Main) {
        val a = adapter ?: throw RadioException(StepWords.BLUETOOTH_OFF)
        val scanner = a.bluetoothLeScanner ?: throw RadioException(StepWords.BLUETOOTH_OFF)
        val found = linkedMapOf<String, FoundClicker>()
        var lastNew = SystemClock.elapsedRealtime()
        // Clickers this phone is bonded with are candidates even when they don't advertise (connected as a keyboard).
        runCatching { a.bondedDevices }.getOrDefault(emptySet()).filter { FoundClicker.isClickerName(name(it)) }.forEach {
            found[it.address] = FoundClicker(it.address, name(it), null, bonded = true)
        }
        val cb = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult) = add(result)
            override fun onBatchScanResults(results: MutableList<ScanResult>) = results.forEach(::add)
            fun add(r: ScanResult) {
                val d = r.device
                if (found[d.address]?.rssi == null) lastNew = SystemClock.elapsedRealtime()
                found[d.address] = FoundClicker(d.address, name(d) ?: r.scanRecord?.deviceName, r.rssi, d.bondState == BluetoothDevice.BOND_BONDED)
            }
        }
        val filter = ScanFilter.Builder().setServiceUuid(ParcelUuid(UUID.fromString(SetupContract.SERVICE_UUID))).build()
        val settings = ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build()
        try {
            scanner.startScan(listOf(filter), settings, cb)
        } catch (e: SecurityException) {
            throw RadioException("Phonepilot needs the Nearby devices permission to find the Phonepilot Keyboard.")
        }
        try {
            val t0 = SystemClock.elapsedRealtime()
            // Stop early once something advertising was found and nothing new showed up for a while.
            while (SystemClock.elapsedRealtime() - t0 < timeoutMs) {
                delay(300)
                val heard = found.values.any { it.rssi != null && it.address !in exclude }
                if (heard && SystemClock.elapsedRealtime() - lastNew > SETTLE_MS) break
            }
        } finally {
            runCatching { scanner.stopScan(cb) }
        }
        FoundClicker.strongestFirst(found.values.filter { it.address !in exclude })
    }

    private fun name(d: BluetoothDevice): String? = runCatching { d.name }.getOrNull()

    // ---- bond ----

    private suspend fun bond(address: String) {
        val d = adapter?.getRemoteDevice(address) ?: throw RadioException(StepWords.BLUETOOTH_OFF)
        if (d.bondState == BluetoothDevice.BOND_BONDED) return
        withTimeoutOrNull(BOND_MS) {
            suspendCancellableCoroutine<Unit> { cont ->
                val rx = object : BroadcastReceiver() {
                    override fun onReceive(c: Context, i: Intent) {
                        val dev = if (Build.VERSION.SDK_INT >= 33) i.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
                            else @Suppress("DEPRECATION") i.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
                        if (dev?.address != address) return
                        when (i.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, -1)) {
                            BluetoothDevice.BOND_BONDED -> { runCatching { ctx.unregisterReceiver(this) }; if (cont.isActive) cont.resume(Unit) }
                            BluetoothDevice.BOND_NONE -> {
                                runCatching { ctx.unregisterReceiver(this) }
                                if (cont.isActive) cont.resumeWith(Result.failure(RadioException(StepWords.PAIRING_FAILED)))
                            }
                        }
                    }
                }
                ctx.registerReceiver(rx, IntentFilter(BluetoothDevice.ACTION_BOND_STATE_CHANGED))
                cont.invokeOnCancellation { runCatching { ctx.unregisterReceiver(rx) } }
                val started = runCatching { d.createBond() }.getOrDefault(false)
                if (!started) {
                    runCatching { ctx.unregisterReceiver(rx) }
                    cont.resumeWith(Result.failure(RadioException("Android didn't start pairing. Keep the Phonepilot Keyboard close and try again.")))
                }
            }
        } ?: throw RadioException(StepWords.PAIRING_FAILED)
    }

    override suspend fun bondForThisPhone(clicker: FoundClicker): Boolean {
        // A 0.3.7 Keyboard advertises just "Phonepilot" (0.3.6: "Tappet Keyboard"); once connected Android knows its full name (and the id).
        val stem = clicker.stem ?: BleName.clickerIdFromName(adapter?.let { a -> runCatching { name(a.getRemoteDevice(clicker.address)) }.getOrNull() })
        val same = FoundClicker.sameKeyboard(stem, scan(SCAN_IDENTITY_MS, emptySet()))
        if (same.isEmpty()) return false
        if (same.any { it.bonded && it.rssi != null }) return true
        val target = same.firstOrNull { !it.bonded } ?: return same.any { it.bonded }
        return runCatching { withContext(Dispatchers.Main) { bond(target.address) }; true }.getOrDefault(false)
    }

    // ---- GATT ----

    private var gatt: BluetoothGatt? = null
    private val ops = Mutex()
    @Volatile private var pending: CompletableDeferred<ByteArray?>? = null
    @Volatile private var ready: CompletableDeferred<Unit>? = null

    override suspend fun connect(clicker: FoundClicker) = withContext(Dispatchers.Main) {
        release()
        bond(clicker.address)
        val d = adapter?.getRemoteDevice(clicker.address) ?: throw RadioException(StepWords.BLUETOOTH_OFF)
        val r = CompletableDeferred<Unit>()
        ready = r
        current.value = null
        gatt = try { d.connectGatt(ctx, false, cb, BluetoothDevice.TRANSPORT_LE) } catch (e: SecurityException) {
            throw RadioException("Phonepilot needs the Nearby devices permission to reach the Phonepilot Keyboard.")
        }
        val ok = withTimeoutOrNull(LINK_MS) { r.await() }
        if (ok == null) { release(); throw RadioException("The Phonepilot Keyboard didn't answer over Bluetooth. Keep it close and try again.") }
    }

    override fun release() {
        ready?.cancel()
        ready = null
        pending?.completeExceptionally(RadioException("The Bluetooth link closed"))
        val g = gatt
        gatt = null
        runCatching { g?.disconnect(); g?.close() }
    }

    private val cb = object : BluetoothGattCallback() {
        override fun onConnectionStateChange(g: BluetoothGatt, status: Int, newState: Int) {
            Log.i(TAG, "connection state=$newState status=$status")
            if (newState == BluetoothProfile.STATE_CONNECTED) {
                scope.launch { setUp(g) }
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                pending?.completeExceptionally(RadioException("The Phonepilot Keyboard disconnected. Keep it close and try again."))
                ready?.completeExceptionally(RadioException(StepWords.PAIRING_FAILED))
                runCatching { g.close() }
                if (gatt === g) gatt = null
            }
        }
        override fun onMtuChanged(g: BluetoothGatt, mtu: Int, status: Int) { pending?.complete(null) }
        override fun onServicesDiscovered(g: BluetoothGatt, status: Int) {
            if (status == BluetoothGatt.GATT_SUCCESS) pending?.complete(null)
            else pending?.completeExceptionally(RadioException("The Phonepilot Keyboard's setup didn't answer. Try again.", status))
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
        val p = pending ?: return
        when (status) {
            BluetoothGatt.GATT_SUCCESS -> p.complete(value)
            BluetoothGatt.GATT_INSUFFICIENT_AUTHENTICATION, BluetoothGatt.GATT_INSUFFICIENT_ENCRYPTION ->
                p.completeExceptionally(RadioException(StepWords.PAIRING_FAILED, status))
            else -> p.completeExceptionally(RadioException("The Phonepilot Keyboard refused that. Try again.", status))
        }
    }

    private fun notified(uuid: UUID, value: ByteArray) {
        runCatching {
            when (uuid.toString()) {
                SetupContract.STATUS_UUID -> SetupMessages.status(value).let { current.value = it; notes.tryEmit(it) }
                SetupContract.NETWORKS_UUID -> networks.value = SetupMessages.networks(value).networks
            }
        }.onFailure { Log.w(TAG, "bad notification on $uuid: ${it.message}") }
    }

    /** Runs one GATT operation and waits for its callback. */
    private suspend fun op(what: String, start: (BluetoothGatt) -> Boolean): ByteArray? = ops.withLock {
        val g = gatt ?: throw RadioException("The Bluetooth link to the Phonepilot Keyboard closed. Try again.")
        val d = CompletableDeferred<ByteArray?>()
        pending = d
        try {
            val started = try { withContext(Dispatchers.Main) { start(g) } } catch (e: SecurityException) { false }
            if (!started) throw RadioException("Bluetooth is busy. Try again.")
            withTimeout(OP_MS) { d.await() }
        } catch (e: kotlinx.coroutines.TimeoutCancellationException) {
            throw RadioException("The Phonepilot Keyboard didn't answer. Keep it close and try again.")
        } finally { pending = null }
    }

    private fun service(g: BluetoothGatt) = g.getService(UUID.fromString(SetupContract.SERVICE_UUID))
    private fun ch(g: BluetoothGatt, uuid: String) = service(g)?.getCharacteristic(UUID.fromString(uuid))

    private suspend fun setUp(g: BluetoothGatt) {
        try {
            op("mtu") { it.requestMtu(SetupContract.MTU) }
            op("discover") { it.discoverServices() }
            if (service(g) == null) {
                // Android caches a bonded device's GATT table; after a firmware update the cache can be stale. Refresh it.
                runCatching { g.javaClass.getMethod("refresh").invoke(g) }
                delay(600)
                op("discover again") { it.discoverServices() }
            }
            if (service(g) == null) throw RadioException("This Phonepilot Keyboard can't be set up from the phone yet. Update the Keyboard, then try again.")
            for (uuid in listOf(SetupContract.STATUS_UUID, SetupContract.NETWORKS_UUID)) enableNotify(g, uuid)
            readStatus()
            ready?.complete(Unit)
        } catch (e: Exception) {
            Log.w(TAG, "setup link failed: ${e.message}")
            ready?.completeExceptionally(e as? RadioException ?: RadioException(StepWords.PAIRING_FAILED))
        }
    }

    private suspend fun enableNotify(g: BluetoothGatt, uuid: String) {
        val c = ch(g, uuid) ?: throw RadioException("This Phonepilot Keyboard can't be set up from the phone yet. Update the Keyboard, then try again.")
        g.setCharacteristicNotification(c, true)
        val cccd = c.getDescriptor(CCCD) ?: return
        val v = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
        op("notify") { gg ->
            if (Build.VERSION.SDK_INT >= 33) gg.writeDescriptor(cccd, v) == BluetoothStatusCodes.SUCCESS
            else @Suppress("DEPRECATION") run { cccd.value = v; gg.writeDescriptor(cccd) }
        }
    }

    override suspend fun readStatus(): SetupStatus {
        val raw = op("read status") { g -> ch(g, SetupContract.STATUS_UUID)?.let { g.readCharacteristic(it) } ?: false }
            ?: throw RadioException("The Phonepilot Keyboard didn't say how it is. Try again.")
        return SetupMessages.status(raw).also { current.value = it }
    }

    /** Throws [pb.core.setup.SetupValidationException] for a value the contract doesn't allow, before anything is sent. */
    override suspend fun send(cmd: SetupCommand) {
        val bytes = SetupMessages.encode(cmd)
        if (cmd is SetupCommand.ScanWifi) networks.value = null
        op("write ${cmd::class.simpleName}") { g ->
            val c = ch(g, SetupContract.CONTROL_UUID) ?: return@op false
            if (Build.VERSION.SDK_INT >= 33) g.writeCharacteristic(c, bytes, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT) == BluetoothStatusCodes.SUCCESS
            else @Suppress("DEPRECATION") run { c.writeType = BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT; c.value = bytes; g.writeCharacteristic(c) }
        }
    }

    override suspend fun awaitStatus(timeoutMs: Long, includeCurrent: Boolean, until: (SetupStatus) -> Boolean): SetupStatus? =
        withTimeoutOrNull(timeoutMs) {
            val now = current.value
            if (includeCurrent && now != null && until(now)) return@withTimeoutOrNull now
            notes.first(until)
        }

    override suspend fun scanWifi(timeoutMs: Long): List<WifiNetwork> {
        send(SetupCommand.ScanWifi)
        return withTimeoutOrNull(timeoutMs) { networks.filterNotNull().first() } ?: emptyList()
    }

    /**
     * The Wi-Fi network this phone is on, when Android tells apps without new permissions (Android 10–11 with the
     * location permission). Null otherwise: the strongest network is offered instead.
     */
    override fun phoneSsid(): String? = runCatching {
        @Suppress("DEPRECATION")
        WifiList.phoneSsid(ctx.getSystemService(WifiManager::class.java)?.connectionInfo?.ssid)
    }.getOrNull()

    private companion object {
        const val TAG = "Clicker"
        val CCCD: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")
        const val SETTLE_MS = 2_500L
        const val SCAN_IDENTITY_MS = 8_000L
        const val BOND_MS = 90_000L
        const val LINK_MS = 30_000L
        const val OP_MS = 10_000L
    }
}
