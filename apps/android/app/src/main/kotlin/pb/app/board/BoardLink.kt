package pb.app.board

import kotlinx.coroutines.flow.StateFlow
import pb.core.setup.SetupCommand
import pb.core.setup.SetupStatus
import pb.core.setup.WifiNetwork

data class FoundBoard(val address: String, val name: String, val rssi: Int?, val bonded: Boolean)

enum class LinkState { IDLE, CONNECTING, READY, FAILED }

/** The board's Bluetooth setup service (contracts/src/setup.ts). */
interface BoardLink {
    val found: StateFlow<List<FoundBoard>>
    val scanning: StateFlow<Boolean>
    val link: StateFlow<LinkState>
    val status: StateFlow<SetupStatus?>
    /** null until the first scan_wifi result. */
    val networks: StateFlow<List<WifiNetwork>?>
    /** Why the link failed, in words for the user. */
    val error: StateFlow<String?>

    fun bluetoothOn(): Boolean
    fun startScan()
    fun stopScan()
    fun isBonded(address: String): Boolean
    /** Starts system pairing and waits for it. Throws BoardException with a reason on failure. */
    suspend fun bond(address: String)
    /** Connects (and keeps reconnecting) to the board's setup service. */
    fun connect(address: String)
    fun disconnect()
    /** Writes one command to `control`. Throws BoardException. */
    suspend fun send(cmd: SetupCommand)
    /** Removes the system bond if the platform lets us; returns false when the user must do it in Bluetooth settings. */
    fun removeBond(address: String): Boolean
}

class BoardException(message: String) : Exception(message)
