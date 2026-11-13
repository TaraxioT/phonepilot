package pb.app

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.SystemClock
import android.util.Log
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.job
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import pb.core.Backoff
import pb.core.Liveness
import pb.core.Messages
import pb.core.PairingPayload
import pb.core.PhoneHello
import pb.core.PhoneProtocol
import java.util.concurrent.TimeUnit

/**
 * Phone socket to the rig's DeviceHub: `wss://<origin>/ws/phone?rig=…` with a Bearer token.
 * Sends [hello] on every open. Liveness: "ping" every 10 s, and if nothing comes back within 8 s the socket is
 * half-open (the network changed under it) and is replaced at once. A network change also replaces it at once.
 * Other failures reconnect with backoff 1→30 s until [stop].
 */
class HubClient(
    private val context: Context,
    private val scope: CoroutineScope,
    private val pairing: PairingPayload,
    private val hello: () -> PhoneHello,
    private val protocol: PhoneProtocol,
) {
    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS) // liveness is ours (pings), not a read timeout
        .build()
    private val backoff = Backoff()
    @Volatile private var ws: WebSocket? = null
    @Volatile private var stopped = false
    /** Set when the socket was dropped on purpose (dead or network change): reconnect without waiting. */
    @Volatile private var reconnectNow = false
    private var loop: Job? = null
    private val cm = context.getSystemService(ConnectivityManager::class.java)
    private var network: Network? = null

    private val netCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(n: Network) {
            val before = network
            network = n
            // The first callback just reports the current network; later ones are real changes.
            if (before != null && before != n) drop("network changed")
        }
        override fun onLost(n: Network) { if (n == network) { network = null; drop("network lost") } }
    }

    fun start() {
        stopped = false
        runCatching { cm?.registerDefaultNetworkCallback(netCallback) }
        loop = scope.launch {
            while (isActive && !stopped) {
                val closed = CompletableDeferred<Unit>()
                connect(closed)
                closed.await()
                if (stopped) break
                if (reconnectNow) { reconnectNow = false; Log.i(TAG, "reconnecting now"); continue }
                val wait = backoff.next()
                Log.i(TAG, "reconnecting in $wait ms")
                delay(wait)
            }
        }
    }

    fun stop() {
        stopped = true
        runCatching { cm?.unregisterNetworkCallback(netCallback) }
        ws?.close(1000, "stopped")
        ws = null
        loop?.cancel()
        RigState.update { it.copy(hub = RigState.Hub.OFF) }
    }

    /** Throws the current socket away; its failure callback ends this connection and the loop reconnects at once. */
    private fun drop(why: String) {
        val s = ws ?: return
        Log.i(TAG, "dropping socket: $why")
        reconnectNow = true
        s.cancel()
    }

    private fun connect(closed: CompletableDeferred<Unit>) {
        RigState.update { it.copy(hub = RigState.Hub.CONNECTING) }
        val req = Request.Builder()
            .url(pairing.phoneSocketUrl())
            .header("Authorization", "Bearer ${pairing.token}")
            .build()
        val live = Liveness(Messages.PING_INTERVAL_MS, Messages.PONG_TIMEOUT_MS)
        var watchdog: Job? = null
        // This connection's requests: cancelled when the socket ends, so a pending wait_req stops with it.
        val requests = SupervisorJob(scope.coroutineContext.job)
        ws = http.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                backoff.reset()
                live.opened(SystemClock.elapsedRealtime())
                Log.i(TAG, "open ${pairing.rigId}")
                webSocket.send(Messages.encode(hello())) // every (re)connect: the hub marks the phone online
                RigState.update { it.copy(hub = RigState.Hub.CONNECTED, lastError = null) }
                watchdog = scope.launch {
                    while (isActive) {
                        delay(1_000)
                        when (live.tick(SystemClock.elapsedRealtime())) {
                            Liveness.Action.PING -> webSocket.send(Messages.PING)
                            Liveness.Action.DEAD -> { Log.i(TAG, "no pong within ${Messages.PONG_TIMEOUT_MS} ms"); drop("dead socket"); break }
                            Liveness.Action.NONE -> Unit
                        }
                    }
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                live.heard(SystemClock.elapsedRealtime())
                if (text == Messages.PONG) return
                // One coroutine per request: PhoneProtocol runs frames one at a time but tree reads, waits and
                // clipboard writes alongside them, so a 60 s wait_req never holds up a frame.
                scope.launch(requests) {
                    val reply = protocol.handle(text) ?: return@launch
                    if (!webSocket.send(reply)) Log.w(TAG, "send failed (${reply.length} chars)")
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                // The hub closes 4002 "frame timeout" / 4003 "phone idle" to make us start over: no backoff.
                if (code == 4002 || code == 4003) reconnectNow = true
                done("closed $code $reason")
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                val code = response?.code
                if (code == 401 || code == 403) RigState.update { it.copy(hub = RigState.Hub.UNAUTHORIZED) }
                done("failure ${code ?: ""} ${t.javaClass.simpleName}: ${t.message}")
            }

            private fun done(why: String) {
                Log.i(TAG, why)
                watchdog?.cancel()
                requests.cancel()
                RigState.update {
                    it.copy(hub = if (it.hub == RigState.Hub.UNAUTHORIZED) it.hub else RigState.Hub.CONNECTING, lastError = why)
                }
                closed.complete(Unit)
            }
        })
    }

    private companion object { const val TAG = "HubClient" }
}
