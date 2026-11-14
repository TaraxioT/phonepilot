package pb.core.setup

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonClassDiscriminator

/** contracts/src/setup.ts: the board's Bluetooth setup service and the app's HTTP API (APP_ROUTES). */
object SetupContract {
    const val SERVICE_UUID = "7b1e0001-5a3c-4c8e-9f2a-3d6b8e1c4f00"
    const val STATUS_UUID = "7b1e0002-5a3c-4c8e-9f2a-3d6b8e1c4f00"
    const val NETWORKS_UUID = "7b1e0003-5a3c-4c8e-9f2a-3d6b8e1c4f00"
    const val CONTROL_UUID = "7b1e0004-5a3c-4c8e-9f2a-3d6b8e1c4f00"
    const val MAX_VALUE_BYTES = 512
    const val MAX_NETWORKS = 7
    const val MTU = 517
    const val SSID_MAX = 32
    const val PASSWORD_MAX = 63

    const val ROUTE_BRIDGE_TOKEN = "/app/bridge-token"
    const val ROUTE_STATUS = "/app/status"
    const val ROUTE_TEST_TAP = "/app/test-tap"
    /** Makes this phone the board's active phone (RigStatus back; 409 busy while a task runs). */
    const val ROUTE_USE_BOARD = "/app/use-board"
    const val HEADER_RIG = "X-Rig-Id"
}

@OptIn(ExperimentalSerializationApi::class)
@Serializable
@JsonClassDiscriminator("op")
sealed interface SetupCommand {
    @Serializable @SerialName("scan_wifi") data object ScanWifi : SetupCommand
    @Serializable @SerialName("set_wifi") data class SetWifi(val ssid: String, val password: String = "") : SetupCommand {
        override fun toString() = "SetWifi(ssid=$ssid, password=***)"
    }
    @Serializable @SerialName("set_server") data class SetServer(val origin: String, val rigId: String, val bridgeToken: String) : SetupCommand {
        override fun toString() = "SetServer(origin=$origin, rigId=$rigId, bridgeToken=***)"
    }
    @Serializable @SerialName("reboot") data object Reboot : SetupCommand
    @Serializable @SerialName("forget") data object Forget : SetupCommand
}

@Serializable enum class WifiState { @SerialName("unset") UNSET, @SerialName("connecting") CONNECTING, @SerialName("connected") CONNECTED, @SerialName("failed") FAILED }
@Serializable enum class ServerState {
    @SerialName("unset") UNSET, @SerialName("connecting") CONNECTING, @SerialName("online") ONLINE,
    @SerialName("auth_failed") AUTH_FAILED, @SerialName("unreachable") UNREACHABLE,
}

@Serializable
data class SetupStatus(
    val fw: String,
    val mode: String,
    val wifi: WifiState,
    val ssid: String? = null,
    val ip: String? = null,
    val rssi: Int? = null,
    val server: ServerState,
    val rigId: String? = null,
    val err: String? = null,
    val bleConnected: Boolean,
)

@Serializable data class WifiNetwork(val ssid: String, val rssi: Int, val secure: Boolean)
@Serializable data class WifiNetworkList(val networks: List<WifiNetwork>)

@Serializable data class AppBridgeTokenResponse(val bridgeToken: String) {
    override fun toString() = "AppBridgeTokenResponse(bridgeToken=***)"
}
@Serializable data class AppTestTapRequest(val x: Double, val y: Double)
@Serializable data class ApiError(val error: String, val detail: String? = null)

@Serializable data class DeviceAck(val t: String = "ack", val id: String, val ok: Boolean, val err: String? = null, val durMs: Long)

/**
 * contracts/src/api.ts RigStatus. [phones] and [you] are optional (older hubs omit them; `you` only on /app/\* answers):
 * without them the app can't tell who holds the board and behaves as if this phone does.
 */
@Serializable data class RigStatus(val rigId: String, val paused: Boolean, val activeRunId: String? = null, val bridge: Bridge, val phone: Phone,
    val phones: List<RigPhone>? = null, val you: String? = null) {
    @Serializable data class Bridge(val online: Boolean, val fw: String? = null, val mode: String? = null, val bleConnected: Boolean, val lastSeen: Long? = null)
    @Serializable data class Screen(val w: Double, val h: Double)
    @Serializable data class Phone(val online: Boolean, val platform: String? = null, val screen: Screen? = null, val appVer: String? = null, val lastSeen: Long? = null)
    /** One phone paired to the rig's board; exactly one is [active]. Defaults keep a partial entry decodable. */
    @Serializable data class RigPhone(val id: String, val name: String = "", val platform: String? = null, val online: Boolean = false,
        val active: Boolean = false, val lastSeen: Long? = null)
}

class SetupValidationException(message: String) : IllegalArgumentException(message)

object SetupMessages {
    val json = Json { encodeDefaults = true; explicitNulls = false; ignoreUnknownKeys = true }

    /** Encodes a command for the `control` characteristic, enforcing the contract's limits. */
    fun encode(cmd: SetupCommand): ByteArray {
        validate(cmd)
        val bytes = json.encodeToString(SetupCommand.serializer(), cmd).toByteArray(Charsets.UTF_8)
        if (bytes.size > SetupContract.MAX_VALUE_BYTES) throw SetupValidationException("command is ${bytes.size} bytes (max ${SetupContract.MAX_VALUE_BYTES})")
        return bytes
    }

    fun validate(cmd: SetupCommand) {
        when (cmd) {
            is SetupCommand.SetWifi -> {
                val n = cmd.ssid.toByteArray(Charsets.UTF_8).size
                if (cmd.ssid.isEmpty() || n > SetupContract.SSID_MAX) throw SetupValidationException("network name must be 1–32 bytes")
                if (cmd.password.length > SetupContract.PASSWORD_MAX) throw SetupValidationException("password must be at most 63 characters")
                if (cmd.password.isNotEmpty() && cmd.password.length < 8) throw SetupValidationException("a Wi-Fi password has at least 8 characters")
            }
            is SetupCommand.SetServer -> {
                if (!cmd.origin.startsWith("https://") || cmd.origin.length > 120) throw SetupValidationException("server must be an https:// address up to 120 characters")
                if (cmd.rigId.isEmpty() || cmd.rigId.length > 64) throw SetupValidationException("rig id must be 1–64 characters")
                if (cmd.bridgeToken.isEmpty() || cmd.bridgeToken.length > 128) throw SetupValidationException("bridge token must be 1–128 characters")
            }
            else -> Unit
        }
    }

    fun status(bytes: ByteArray): SetupStatus = json.decodeFromString(SetupStatus.serializer(), bytes.toString(Charsets.UTF_8))
    fun networks(bytes: ByteArray): WifiNetworkList = json.decodeFromString(WifiNetworkList.serializer(), bytes.toString(Charsets.UTF_8))
}

/** Presentation helpers for the Wi-Fi list. */
object WifiList {
    /** Strongest first, one entry per SSID, hidden (blank) SSIDs dropped. The firmware does this too; the app doesn't rely on it. */
    fun tidy(list: List<WifiNetwork>): List<WifiNetwork> =
        list.filter { it.ssid.isNotBlank() }.sortedByDescending { it.rssi }.distinctBy { it.ssid }

    /**
     * The network to offer first: the one this phone is on, if the board can see it, else the strongest. Only the
     * password is then asked for. [phoneSsid] is what Android reports, quotes and `<unknown ssid>` included.
     */
    fun preselect(list: List<WifiNetwork>, phoneSsid: String?): WifiNetwork? {
        val tidy = tidy(list)
        val mine = phoneSsid(phoneSsid)
        return tidy.firstOrNull { it.ssid == mine } ?: tidy.firstOrNull()
    }

    /** Android's WifiInfo.ssid → a plain name, or null when it's hidden from the app ("<unknown ssid>", blank). */
    fun phoneSsid(raw: String?): String? {
        val s = raw?.trim() ?: return null
        if (s.isEmpty() || s == "<unknown ssid>" || s == "0x") return null
        return if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) s.substring(1, s.length - 1).ifEmpty { null } else s
    }

    /** 0–4 signal bars. */
    fun bars(rssi: Int): Int = when {
        rssi >= -55 -> 4
        rssi >= -65 -> 3
        rssi >= -75 -> 2
        rssi >= -85 -> 1
        else -> 0
    }

    /**
     * Whether Join is enabled. Any characters are allowed (the password goes as JSON, so `$`, `#`, quotes and
     * backslashes are fine); only the lengths are checked. `other` = a typed network name, where an empty password
     * means an open network.
     */
    fun canJoin(ssid: String, password: String, secure: Boolean, other: Boolean): Boolean {
        val n = ssid.trim().toByteArray(Charsets.UTF_8).size
        if (n == 0 || n > SetupContract.SSID_MAX) return false
        if (password.length > SetupContract.PASSWORD_MAX) return false
        return when {
            other -> password.isEmpty() || password.length >= 8
            secure -> password.length >= 8
            else -> true
        }
    }

    /** Human words for the firmware's `err` codes. */
    fun explain(err: String?): String = when (err) {
        null -> "Something went wrong"
        "wrong_password" -> "Wrong password"
        "no_ap" -> "Network not found. Is the board in range, and is it a 2.4 GHz network?"
        "timeout" -> "The board couldn't get online in 30 seconds. Check the password, and that the network is 2.4 GHz (the board can't use 5 GHz)."
        "assoc_failed" -> "The network refused the board. Check the password, and that the network is 2.4 GHz with WPA2."
        "auth_failed" -> "The server rejected the board's key"
        "dns" -> "The board couldn't look up the server (DNS)"
        "tls" -> "The board couldn't make a secure connection to the server"
        "auth" -> "The server rejected the board's token"
        else -> if (err.startsWith("wifi_")) "Wi-Fi error ${err.removePrefix("wifi_")}. Check the password and try again."
            else err.replace('_', ' ').replaceFirstChar { it.uppercase() }
    }
}
