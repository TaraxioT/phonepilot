package pb.app.api

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import pb.core.PairingPayload
import pb.core.setup.ApiError
import pb.core.setup.AppBridgeTokenResponse
import pb.core.setup.AppTestTapRequest
import pb.core.setup.BoardHolder
import pb.core.setup.DeviceAck
import pb.core.setup.RigStatus
import pb.core.setup.SetupContract
import pb.core.setup.SetupMessages
import java.io.IOException
import java.util.concurrent.TimeUnit

/** The app's setup-only HTTP API (contracts/src/setup.ts APP_ROUTES). */
interface AppApi {
    suspend fun bridgeToken(): String
    suspend fun status(): RigStatus
    suspend fun testTap(x: Double, y: Double): DeviceAck
    /**
     * POST /app/use-board: makes this phone the board's active phone; the board restarts as a touch screen. A no-op when
     * this phone already holds it. Throws AppApiException("busy") while a task runs.
     */
    suspend fun useBoard(): RigStatus
}

/** `code` is the ApiError code (or "http_<status>" / "network"); the message is for the user. */
class AppApiException(val code: String, message: String) : Exception(message)

class HttpAppApi(private val pairing: () -> PairingPayload?) : AppApi {
    private val http = OkHttpClient.Builder().connectTimeout(10, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).build()
    private val jsonType = "application/json".toMediaType()

    private suspend fun call(method: String, path: String, body: String? = null): String = withContext(Dispatchers.IO) {
        val p = pairing() ?: throw AppApiException("not_paired", "This phone isn't connected to a server yet")
        val req = Request.Builder().url(p.origin + path)
            .header("Authorization", "Bearer ${p.token}")
            .header(SetupContract.HEADER_RIG, p.rigId)
            .method(method, body?.toRequestBody(jsonType) ?: if (method == "POST") "{}".toRequestBody(jsonType) else null)
            .build()
        val res = try { http.newCall(req).execute() } catch (e: IOException) {
            throw AppApiException("network", "Can't reach ${p.origin}. Check the phone's internet connection.")
        }
        res.use {
            val text = it.body.string()
            if (it.isSuccessful) return@withContext text
            val err = runCatching { SetupMessages.json.decodeFromString(ApiError.serializer(), text) }.getOrNull()
            val code = err?.error ?: "http_${it.code}"
            throw AppApiException(code, explain(code, it.code, err?.detail))
        }
    }

    private fun explain(code: String, http: Int, detail: String?): String = when {
        http == 401 || http == 403 -> "The server didn't accept this phone. Scan the pairing QR code again."
        code == "bridge_offline" -> "The board isn't connected to the cloud"
        code == "busy" -> "The board is busy with a task. Try again in a moment."
        code == "paused" -> "This rig is paused on the website"
        http == 404 -> "The server doesn't support app setup yet (needs the latest cloud update)"
        else -> detail ?: "Server error ($code)"
    }

    override suspend fun bridgeToken(): String =
        SetupMessages.json.decodeFromString(AppBridgeTokenResponse.serializer(), call("POST", SetupContract.ROUTE_BRIDGE_TOKEN)).bridgeToken

    override suspend fun status(): RigStatus =
        SetupMessages.json.decodeFromString(RigStatus.serializer(), call("GET", SetupContract.ROUTE_STATUS))

    override suspend fun testTap(x: Double, y: Double): DeviceAck {
        val body = SetupMessages.json.encodeToString(AppTestTapRequest.serializer(), AppTestTapRequest(x, y))
        return SetupMessages.json.decodeFromString(DeviceAck.serializer(), call("POST", SetupContract.ROUTE_TEST_TAP, body))
    }

    override suspend fun useBoard(): RigStatus = try {
        SetupMessages.json.decodeFromString(RigStatus.serializer(), call("POST", SetupContract.ROUTE_USE_BOARD))
    } catch (e: AppApiException) {
        // 409 busy: a task holds the rig. Anything else keeps the server's own words (e.g. the other phone never connected).
        throw if (e.code == "busy" || e.code == "http_409") AppApiException("busy", BoardHolder.explainUseError("busy", null)) else e
    }
}

/**
 * Debug builds: a server that always says yes. The test tap can't really tap, so the wizard asks you to tap the target.
 * The board is shared with a simulated iPhone that holds it until "Use it here".
 */
class FakeAppApi(private val boardOnline: () -> Boolean) : AppApi {
    @Volatile private var iphoneHolds = true
    override suspend fun bridgeToken(): String { delay(600); return "bt_simulated" }
    override suspend fun status(): RigStatus {
        delay(400)
        val on = boardOnline()
        val active = if (iphoneHolds) "ph_sim_ios" else "ph_sim_android"
        return RigStatus("rig_simulated", false, null, RigStatus.Bridge(on, "0.2.0-sim", if (iphoneHolds) "abs_mouse" else "touch", on, null),
            RigStatus.Phone(true, if (iphoneHolds) "ios" else "android", RigStatus.Screen(1440.0, 3200.0), "0.2.0", null),
            phones = listOf(
                RigStatus.RigPhone("ph_sim_android", "This phone", "android", true, active == "ph_sim_android"),
                RigStatus.RigPhone("ph_sim_ios", "Simulated iPhone", "ios", true, active == "ph_sim_ios"),
            ), you = "ph_sim_android")
    }
    override suspend fun useBoard(): RigStatus { delay(500); iphoneHolds = false; return status() }
    override suspend fun testTap(x: Double, y: Double): DeviceAck { delay(300); return DeviceAck(id = "sim", ok = true, durMs = 60) }
}
