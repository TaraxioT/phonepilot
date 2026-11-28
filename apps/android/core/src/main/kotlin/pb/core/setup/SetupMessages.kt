package pb.core.setup

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonClassDiscriminator

/**
 * contracts/src/setup.ts: the Clicker's Bluetooth setup service and the app's HTTP API (APP_ROUTES). Phones first:
 * every /app/\* call carries only `Authorization: Bearer <phoneToken>`; the server resolves the phone → its hub.
 */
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
    const val PHONE_ID_MAX = 40
    const val DETAIL_MAX = 200

    /** ATT "Value Not Allowed": firmware before 0.3.0 rejects the setup `claim` with it; apps ignore it. */
    const val ATT_VALUE_NOT_ALLOWED = 0x13

    /** contracts/src/device.ts CLICKER_FEATURES_FW: setup claim, select_phone, the `ui` command. */
    const val CLICKER_FEATURES_FW = "0.3.0"

    const val ROUTE_STATUS = "/app/status"
    const val ROUTE_SETUP_PROGRESS = "/app/setup-progress"
    const val ROUTE_ATTACH = "/app/attach"
    const val ROUTE_NEW_CLICKER = "/app/clickers"
    const val ROUTE_BRIDGE_TOKEN = "/app/bridge-token"
    const val ROUTE_USE_CLICKER = "/app/use-clicker"
    const val ROUTE_DETACH = "/app/detach"
    const val ROUTE_TEST_TAP = "/app/test-tap"
    const val ROUTE_ACTIVITY = "/app/activity"

    /** A phone with no Clicker has a hub of its own, named with this prefix (decision D-4). */
    const val PHONE_HUB_PREFIX = "phone:"
}

@OptIn(ExperimentalSerializationApi::class)
@Serializable
@JsonClassDiscriminator("op")
sealed interface SetupCommand {
    @Serializable @SerialName("scan_wifi") data object ScanWifi : SetupCommand
    @Serializable @SerialName("set_wifi") data class SetWifi(val ssid: String, val password: String = "") : SetupCommand {
        override fun toString() = "SetWifi(ssid=$ssid, password=***)"
    }
    /** `rigId` is the contract's field name for the Clicker's id. */
    @Serializable @SerialName("set_server") data class SetServer(val origin: String, val rigId: String, val bridgeToken: String) : SetupCommand {
        override fun toString() = "SetServer(origin=$origin, clicker=$rigId, bridgeToken=***)"
    }
    @Serializable @SerialName("reboot") data object Reboot : SetupCommand
    @Serializable @SerialName("forget") data object Forget : SetupCommand
    /** fw ≥ 0.3.0: tells the Clicker which phone this bonded link is. Older firmware rejects it with ATT 0x13. */
    @Serializable @SerialName("claim") data class Claim(val phoneId: String) : SetupCommand
}

@Serializable enum class WifiState { @SerialName("unset") UNSET, @SerialName("connecting") CONNECTING, @SerialName("connected") CONNECTED, @SerialName("failed") FAILED }
@Serializable enum class ServerState {
    @SerialName("unset") UNSET, @SerialName("connecting") CONNECTING, @SerialName("online") ONLINE,
    @SerialName("auth_failed") AUTH_FAILED, @SerialName("unreachable") UNREACHABLE,
}

/** The setup service's `status` characteristic. [rigId] is the Clicker's id on the server it is set up for. */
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
    /** fw ≥ 0.3.0: the phone this link is claimed as. */
    val phoneId: String? = null,
)

@Serializable data class WifiNetwork(val ssid: String, val rssi: Int, val secure: Boolean)
@Serializable data class WifiNetworkList(val networks: List<WifiNetwork>)

@Serializable data class AppBridgeTokenResponse(val bridgeToken: String) {
    override fun toString() = "AppBridgeTokenResponse(bridgeToken=***)"
}
@Serializable data class AppTestTapRequest(val x: Double, val y: Double)
@Serializable data class ApiError(val error: String, val detail: String? = null)
@Serializable data class AttachClickerRequest(val clickerId: String)
/** A brand-new Clicker's server settings, for setup `set_server`. Shown once. */
@Serializable data class AppNewClickerResponse(val clickerId: String, val bridgeToken: String, val origin: String) {
    override fun toString() = "AppNewClickerResponse(clickerId=$clickerId, bridgeToken=***, origin=$origin)"
}

@Serializable data class DeviceAck(val t: String = "ack", val id: String, val ok: Boolean, val err: String? = null, val durMs: Long)

/** contracts SetupStep, in the order the steps happen. */
@Serializable enum class SetupStep {
    @SerialName("linked") LINKED,
    @SerialName("screen") SCREEN,
    @SerialName("permissions") PERMISSIONS,
    @SerialName("clicker_found") CLICKER_FOUND,
    @SerialName("clicker_connected") CLICKER_CONNECTED,
    @SerialName("clicker_wifi") CLICKER_WIFI,
    @SerialName("clicker_online") CLICKER_ONLINE,
    @SerialName("test_tap") TEST_TAP,
    @SerialName("ready") READY,
}

@Serializable enum class StepState { @SerialName("active") ACTIVE, @SerialName("done") DONE, @SerialName("failed") FAILED, @SerialName("skipped") SKIPPED }

/** POST /app/setup-progress. [detail] is plain words, at most 200 characters. */
@Serializable data class SetupProgressRequest(val step: SetupStep, val state: StepState, val detail: String? = null) {
    companion object {
        fun of(step: SetupStep, state: StepState, detail: String? = null) =
            SetupProgressRequest(step, state, detail?.trim()?.takeIf { it.isNotEmpty() }?.take(SetupContract.DETAIL_MAX))
    }
}

@Serializable data class SetupStepRecord(val state: StepState, val detail: String? = null, val at: Long)

/** GET /app/activity: what the AI is doing on this phone now (its newest task, for 10 minutes after it ends). */
@Serializable data class AppActivity(val run: Run? = null) {
    @Serializable data class Run(val id: String, val prompt: String? = null, val status: String, val step: Int = 0,
        val last: String? = null, val startedAt: Long, val endedAt: Long? = null)
}

/**
 * contracts/src/api.ts RigStatus: the status of the phone's hub (its Clicker with the phones attached to it, or
 * `phone:<id>` with no Clicker). [phones], [clicker] and [you] are optional (older hubs omit them; `you` only on /app/\*).
 */
@Serializable data class RigStatus(val rigId: String, val paused: Boolean, val activeRunId: String? = null, val bridge: Bridge, val phone: Phone,
    val phones: List<RigPhone>? = null, val clicker: Clicker? = null, val you: String? = null) {
    @Serializable data class Bridge(val online: Boolean, val fw: String? = null, val mode: String? = null, val bleConnected: Boolean, val lastSeen: Long? = null)
    @Serializable data class Screen(val w: Double, val h: Double)
    @Serializable data class Phone(val online: Boolean, val platform: String? = null, val screen: Screen? = null, val appVer: String? = null, val lastSeen: Long? = null)
    /**
     * One phone of the hub; on a Clicker hub exactly one is [active] (the phone the Clicker serves). [attach] is
     * "pending" (server linked, Bluetooth not finished) or "attached"; [clickerConnected] = this phone is active and
     * the Clicker is online and connected to it over Bluetooth in its mode.
     */
    @Serializable data class RigPhone(val id: String, val name: String = "", val platform: String? = null, val online: Boolean = false,
        val active: Boolean = false, val lastSeen: Long? = null, val setup: Map<String, SetupStepRecord>? = null,
        val attach: String? = null, val clickerConnected: Boolean? = null)
    @Serializable data class Clicker(val id: String, val name: String, val fw: String? = null, val features: Features = Features())
    @Serializable data class Features(val selectPhone: Boolean = false, val ui: Boolean = false, val iosAttach: Boolean = false)

    /** A hub of its own: the phone has no Clicker. */
    val phoneOnly: Boolean get() = rigId.startsWith(SetupContract.PHONE_HUB_PREFIX)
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
                if (cmd.ssid.isEmpty() || n > SetupContract.SSID_MAX) throw SetupValidationException("The network name must be 1 to 32 bytes")
                if (cmd.password.length > SetupContract.PASSWORD_MAX) throw SetupValidationException("The password can have at most 63 characters")
                if (cmd.password.isNotEmpty() && cmd.password.length < 8) throw SetupValidationException("A Wi-Fi password has at least 8 characters")
            }
            is SetupCommand.SetServer -> {
                if (!cmd.origin.startsWith("https://") || cmd.origin.length > 120) throw SetupValidationException("The server must be an https:// address up to 120 characters")
                if (cmd.rigId.isEmpty() || cmd.rigId.length > 64) throw SetupValidationException("The Phonepilot Keyboard's server settings are incomplete")
                if (cmd.bridgeToken.isEmpty() || cmd.bridgeToken.length > 128) throw SetupValidationException("The Phonepilot Keyboard's server settings are incomplete")
            }
            is SetupCommand.Claim -> {
                if (cmd.phoneId.isEmpty() || cmd.phoneId.length > SetupContract.PHONE_ID_MAX) throw SetupValidationException("This phone's link is incomplete")
            }
            else -> Unit
        }
    }

    fun status(bytes: ByteArray): SetupStatus = json.decodeFromString(SetupStatus.serializer(), bytes.toString(Charsets.UTF_8))
    fun networks(bytes: ByteArray): WifiNetworkList = json.decodeFromString(WifiNetworkList.serializer(), bytes.toString(Charsets.UTF_8))
}

/** Dotted firmware versions (contracts/src/device.ts fwAtLeast): missing or non-numeric parts count as 0. */
object Firmware {
    fun atLeast(fw: String?, min: String): Boolean {
        if (fw.isNullOrBlank()) return false
        val a = fw.split('.', '+', '-').map { it.toIntOrNull() ?: 0 }
        val b = min.split('.').map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(a.size, b.size, 3)) {
            val d = a.getOrElse(i) { 0 } - b.getOrElse(i) { 0 }
            if (d != 0) return d > 0
        }
        return true
    }

    /** Setup claim, select_phone and the screen/light command. */
    fun hasClickerFeatures(fw: String?) = atLeast(fw, SetupContract.CLICKER_FEATURES_FW)
}

/** Presentation helpers for the Wi-Fi list. */
object WifiList {
    /** Strongest first, one entry per SSID, hidden (blank) SSIDs dropped. The firmware does this too; the app doesn't rely on it. */
    fun tidy(list: List<WifiNetwork>): List<WifiNetwork> =
        list.filter { it.ssid.isNotBlank() }.sortedByDescending { it.rssi }.distinctBy { it.ssid }

    /**
     * The network to offer first: the one this phone is on, if the Clicker can see it, else the strongest. Only the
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

    /** Plain words for the firmware's `err` codes: what happened, and what to do. */
    fun explain(err: String?): String = when (err) {
        null -> "The Phonepilot Keyboard couldn't join. Check the password and try again."
        "wrong_password" -> "Wrong Wi-Fi password. Check it and try again."
        "no_ap" -> "The Phonepilot Keyboard can't find that network. Keep it in range, and use a 2.4 GHz network."
        "timeout" -> "The Phonepilot Keyboard couldn't join in 30 seconds. Check the password, and that the network is 2.4 GHz."
        "assoc_failed" -> "The network refused the Phonepilot Keyboard. Check the password, and that the network is 2.4 GHz with WPA2."
        "auth_failed", "auth" -> "Phonepilot didn't accept the Phonepilot Keyboard. Try again."
        "dns" -> "The Phonepilot Keyboard can't find Phonepilot on this network. Check that the Wi-Fi has internet."
        "tls" -> "The Phonepilot Keyboard couldn't make a secure connection to Phonepilot. Check that the Wi-Fi has internet."
        else -> if (err.startsWith("wifi_")) "The Phonepilot Keyboard couldn't join (Wi-Fi error ${err.removePrefix("wifi_")}). Check the password and try again."
            else "The Phonepilot Keyboard couldn't join: ${err.replace('_', ' ')}. Try again."
    }
}
