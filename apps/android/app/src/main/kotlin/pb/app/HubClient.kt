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
import kotlinx.coroutines.cancel
import kotlinx.coroutines.job
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import pb.core.Backoff
import pb.core.HubClose
import pb.core.Liveness
import pb.core.Messages
import pb.core.PairingPayload
import pb.core.PhoneHello
import pb.core.PhoneProtocol
import java.util.concurrent.TimeUnit

/**
 * The phone socket: `wss://<origin>/ws/phone` with `Authorization: Bearer <phoneToken>` only. The server finds the
 * phone's hub from the token, so attaching, moving or detaching the Clicker never needs a new link.
 * Sends [hello] on every open. Liveness: "ping" every 10 s, and if nothing comes back within 8 s the socket is
 * half-open (the network changed under it) and is replaced at once. A network change also replaces it at once.
 * Close codes follow [HubClose]: 4005 (moved to another hub) reconnects at once with the same token and calls
 * [onMoved]; 4004 (phone removed) or a refused token stops for good and calls [onRemoved]. Other failures reconnect
 * with backoff 1→30 s until [stop].
 * Right after each hello, [onOpened] runs (the screen `state` goes out there); [send] sends anything else unasked.
 */
class HubClient(
    private val context: Context,
    private val scope: CoroutineScope,
    private val pairing: PairingPayload,
    private val hello: () -> PhoneHello,
    private val protocol: PhoneProtocol,
    private val onMoved: () -> Unit = {},
    private val onRemoved: () -> Unit = {},
    private val onOpened: (HubClient) -> Unit = {},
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
    /** The phone is gone from the account: never reconnect. */
    @Volatile private var removed = false
    /** The socket once its hello went out; null while connecting or closed. */
    @Volatile private var open: WebSocket? = null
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
                if (removed) { Log.i(TAG, "phone removed: not reconnecting"); break }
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
        open = null
        ws?.close(1000, "stopped")
        ws = null
        loop?.cancel()
        PhoneState.update { it.copy(hub = if (it.hub == PhoneState.Hub.REMOVED) it.hub else PhoneState.Hub.OFF) }
    }

    /** Sends [text] on the open socket. False while connecting or closed (the next hello's [onOpened] catches up). */
    fun send(text: String): Boolean = open?.send(text) ?: false

    /** Throws the current socket away; its failure callback ends this connection and the loop reconnects at once. */
    private fun drop(why: String) {
        val s = ws ?: return
        Log.i(TAG, "dropping socket: $why")
        reconnectNow = true
        s.cancel()
    }

    private fun connect(closed: CompletableDeferred<Unit>) {
        PhoneState.update { it.copy(hub = PhoneState.Hub.CONNECTING) }
        val req = Request.Builder()
            .url(pairing.phoneSocketUrl())
            .header("Authorization", "Bearer ${pairing.token}")
            .build()
        val live = Liveness(Messages.PING_INTERVAL_MS, Messages.PONG_TIMEOUT_MS)
        var watchdog: Job? = null
        // This connection's requests: a child scope of the service's, cancelled when the socket ends, so a pending
        // wait_req stops with it. Supervised, so one failed request doesn't cancel the others.
        val requestScope = CoroutineScope(scope.coroutineContext + SupervisorJob(scope.coroutineContext.job))
        ws = http.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                backoff.reset()
                live.opened(SystemClock.elapsedRealtime())
                Log.i(TAG, "open")
                webSocket.send(Messages.encode(hello())) // every (re)connect: the hub marks the phone online
                open = webSocket
                runCatching { onOpened(this@HubClient) }.onFailure { Log.w(TAG, "after hello", it) }
                PhoneState.update { it.copy(hub = PhoneState.Hub.CONNECTED, lastError = null) }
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
                requestScope.launch {
                    val reply = protocol.handle(text) ?: return@launch
                    if (!webSocket.send(reply)) Log.w(TAG, "send failed (${reply.length} chars)")
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                when (HubClose.onClose(code)) {
                    HubClose.Next.RECONNECT_NOW -> {
                        reconnectNow = true
                        if (code == HubClose.MOVED) { PhoneState.update { it.copy(moves = it.moves + 1) }; onMoved() }
                    }
                    HubClose.Next.REMOVED -> gone()
                    HubClose.Next.BACKOFF -> Unit
                }
                done(webSocket, "closed $code $reason")
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                val code = response?.code
                if (HubClose.onRefused(code) == HubClose.Next.REMOVED) gone()
                done(webSocket, "failure ${code ?: ""} ${t.javaClass.simpleName}: ${t.message}")
            }

            private fun gone() {
                removed = true
                PhoneState.update { it.copy(hub = PhoneState.Hub.REMOVED, lastError = HubClose.REMOVED_TEXT) }
                onRemoved()
            }

            private fun done(webSocket: WebSocket, why: String) {
                Log.i(TAG, why)
                if (open === webSocket) open = null
                watchdog?.cancel()
                requestScope.cancel()
                // After stop() the service already said OFF; the close handshake must not turn it back to CONNECTING.
                if (HubClose.showsReconnecting(stopped, removed)) PhoneState.update {
                    if (it.hub == PhoneState.Hub.REMOVED) it else it.copy(hub = PhoneState.Hub.CONNECTING, lastError = why)
                }
                closed.complete(Unit)
            }
        })
    }

    private companion object { const val TAG = "HubClient" }
}
