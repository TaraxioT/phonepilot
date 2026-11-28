package pb.app.api

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import pb.core.HubClose
import pb.core.PairingPayload
import pb.core.setup.ApiError
import pb.core.setup.AppActivity
import pb.core.setup.AppApiException
import pb.core.setup.AppBridgeTokenResponse
import pb.core.setup.AppNewClickerResponse
import pb.core.setup.AppTestTapRequest
import pb.core.setup.AttachClickerRequest
import pb.core.setup.AttachServer
import pb.core.setup.DeviceAck
import pb.core.setup.RigStatus
import pb.core.setup.SetupContract
import pb.core.setup.SetupMessages
import pb.core.setup.SetupProgressRequest
import pb.core.setup.StepWords
import pb.core.setup.UseServer
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * The phone app's HTTP API (contracts/src/setup.ts APP_ROUTES). Every call carries only `Authorization: Bearer
 * <phoneToken>`: the server finds the phone, and its hub, from the token. Failures throw [AppApiException] with the
 * ApiError code and plain words; a refused token calls [onRemoved] (the phone was deleted on the computer).
 */
class AppApi(private val pairing: () -> PairingPayload?, private val onRemoved: () -> Unit) : AttachServer, UseServer {
    private val http = OkHttpClient.Builder().connectTimeout(10, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).build()
    private val jsonType = "application/json".toMediaType()
    private val json = SetupMessages.json

    private suspend fun call(method: String, path: String, body: String? = null): String = withContext(Dispatchers.IO) {
        val p = pairing() ?: throw AppApiException("not_linked", "This phone isn't linked yet. Scan the code on the computer.")
        val req = Request.Builder().url(p.origin + path)
            .header("Authorization", "Bearer ${p.token}")
            .method(method, body?.toRequestBody(jsonType) ?: if (method == "POST") "{}".toRequestBody(jsonType) else null)
            .build()
        val res = try { http.newCall(req).execute() } catch (e: IOException) {
            throw AppApiException("network", "Can't reach Phonepilot. Check this phone's internet connection.")
        }
        res.use {
            val text = it.body.string()
            if (it.isSuccessful) return@withContext text
            val err = runCatching { json.decodeFromString(ApiError.serializer(), text) }.getOrNull()
            val code = err?.error ?: "http_${it.code}"
            if (it.code == 401 || it.code == 403) {
                onRemoved()
                throw AppApiException("unauthorized", HubClose.REMOVED_TEXT)
            }
            throw AppApiException(code, explain(code, it.code, err?.detail))
        }
    }

    private fun explain(code: String, http: Int, detail: String?): String = when {
        code == "bridge_offline" -> "The Phonepilot Keyboard is offline. Check that it is plugged in and on Wi-Fi, then try again."
        code == "busy" -> StepWords.BUSY
        code == "paused" -> "Tasks are paused on the computer. Resume them there, then try again."
        code == "needs_clicker" -> detail ?: "Attach a Phonepilot Keyboard so the AI can work on this phone."
        code == "not_found" -> "Phonepilot doesn't know that Phonepilot Keyboard."
        http == 404 -> "Phonepilot needs an update for this. Try again later."
        http >= 500 -> "Phonepilot had a problem. Try again in a moment."
        else -> detail?.takeIf { it.isNotBlank() && !looksInternal(it) } ?: "Phonepilot said no to that. Try again."
    }

    /** Server details meant for developers ("rig …", "phone ph_…") never reach the screen. */
    private fun looksInternal(s: String) = Regex("(?i)\\b(rig|board|bridge|hub|token|runner|device)\\b|\\b(ph|rig)_[A-Za-z0-9]").containsMatchIn(s)

    private suspend fun <T> get(path: String, s: KSerializer<T>): T = json.decodeFromString(s, call("GET", path))
    private suspend fun <T> post(path: String, s: KSerializer<T>, body: String? = null): T = json.decodeFromString(s, call("POST", path, body))

    override suspend fun status(): RigStatus = get(SetupContract.ROUTE_STATUS, RigStatus.serializer())
    suspend fun activity(): AppActivity = get(SetupContract.ROUTE_ACTIVITY, AppActivity.serializer())
    suspend fun setupProgress(r: SetupProgressRequest) {
        call("POST", SetupContract.ROUTE_SETUP_PROGRESS, json.encodeToString(SetupProgressRequest.serializer(), r))
    }
    override suspend fun attach(clickerId: String): RigStatus =
        post(SetupContract.ROUTE_ATTACH, RigStatus.serializer(), json.encodeToString(AttachClickerRequest.serializer(), AttachClickerRequest(clickerId)))
    override suspend fun newClicker(): AppNewClickerResponse = post(SetupContract.ROUTE_NEW_CLICKER, AppNewClickerResponse.serializer())
    override suspend fun bridgeToken(): String = post(SetupContract.ROUTE_BRIDGE_TOKEN, AppBridgeTokenResponse.serializer()).bridgeToken
    override suspend fun testTap(x: Double, y: Double): DeviceAck =
        post(SetupContract.ROUTE_TEST_TAP, DeviceAck.serializer(), json.encodeToString(AppTestTapRequest.serializer(), AppTestTapRequest(x, y)))
    /** "Use it here": 409 busy during a task; 409 with "Update the Clicker …" for two phones of a kind on older firmware. */
    override suspend fun useClicker(): RigStatus = post(SetupContract.ROUTE_USE_CLICKER, RigStatus.serializer())
    /** Server side only: the Clicker keeps its Bluetooth bond. Returns the status of this phone's own hub. */
    suspend fun detach(): RigStatus = post(SetupContract.ROUTE_DETACH, RigStatus.serializer())
}
