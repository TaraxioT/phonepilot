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
}

/** Debug builds: a server that always says yes. The test tap can't really tap, so the wizard asks you to tap the target. */
class FakeAppApi(private val boardOnline: () -> Boolean) : AppApi {
    override suspend fun bridgeToken(): String { delay(600); return "bt_simulated" }
    override suspend fun status(): RigStatus {
        delay(400)
        val on = boardOnline()
        return RigStatus("rig_simulated", false, null, RigStatus.Bridge(on, "0.2.0-sim", "touch", on, null),
            RigStatus.Phone(true, "android", RigStatus.Screen(1440.0, 3200.0), "0.2.0", null))
    }
    override suspend fun testTap(x: Double, y: Double): DeviceAck { delay(300); return DeviceAck(id = "sim", ok = true, durMs = 60) }
}
