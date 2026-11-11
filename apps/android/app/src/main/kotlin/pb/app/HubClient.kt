package pb.app

import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import pb.core.Backoff
import pb.core.Messages
import pb.core.PairingPayload
import pb.core.PhoneHello
import pb.core.PhoneProtocol
import java.util.concurrent.TimeUnit

/**
 * Phone socket to the rig's DeviceHub: `wss://<origin>/ws/phone?rig=…` with a Bearer token.
 * Sends [hello] on open and "ping" every 20 s; reconnects with backoff 1→30 s until [stop].
 */
class HubClient(
    private val scope: CoroutineScope,
    private val pairing: PairingPayload,
    private val hello: () -> PhoneHello,
    private val protocol: PhoneProtocol,
) {
    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()
    private val backoff = Backoff()
    private val handling = Mutex() // one frame at a time, in arrival order
    @Volatile private var ws: WebSocket? = null
    @Volatile private var stopped = false
    private var loop: Job? = null

    fun start() {
        stopped = false
        loop = scope.launch {
            while (isActive && !stopped) {
                val closed = kotlinx.coroutines.CompletableDeferred<Unit>()
                connect(closed)
                closed.await()
                if (stopped) break
                val wait = backoff.next()
                Log.i(TAG, "reconnecting in $wait ms")
                delay(wait)
            }
        }
    }

    fun stop() {
        stopped = true
        ws?.close(1000, "stopped")
        ws = null
        loop?.cancel()
        RigState.update { it.copy(hub = RigState.Hub.OFF) }
    }

    private fun connect(closed: kotlinx.coroutines.CompletableDeferred<Unit>) {
        RigState.update { it.copy(hub = RigState.Hub.CONNECTING) }
        val req = Request.Builder()
            .url(pairing.phoneSocketUrl())
            .header("Authorization", "Bearer ${pairing.token}")
            .build()
        var pinger: Job? = null
        ws = http.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                backoff.reset()
                webSocket.send(Messages.encode(hello()))
                RigState.update { it.copy(hub = RigState.Hub.CONNECTED, lastError = null) }
                pinger = scope.launch {
                    while (isActive) { delay(Messages.PING_INTERVAL_MS); webSocket.send(Messages.PING) }
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                scope.launch {
                    val reply = handling.withLock { protocol.handle(text) } ?: return@launch
                    if (!webSocket.send(reply)) Log.w(TAG, "send failed (${reply.length} chars)")
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = done("closed $code $reason")

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                val code = response?.code
                if (code == 401 || code == 403) RigState.update { it.copy(hub = RigState.Hub.UNAUTHORIZED) }
                done("failure ${code ?: ""} ${t.javaClass.simpleName}: ${t.message}")
            }

            private fun done(why: String) {
                Log.i(TAG, why)
                pinger?.cancel()
                RigState.update {
                    it.copy(hub = if (it.hub == RigState.Hub.UNAUTHORIZED) it.hub else RigState.Hub.CONNECTING, lastError = why)
                }
                closed.complete(Unit)
            }
        })
    }

    private companion object { const val TAG = "HubClient" }
}
