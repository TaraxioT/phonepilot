package pb.core

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

sealed interface FrameResult {
    /** [response]'s `id` is replaced with the request's id. */
    data class Ok(val response: FrameResponse) : FrameResult
    data class Err(val code: FrameErrorCode) : FrameResult
}

sealed interface SaveImageResult {
    /** [name] = the file name the gallery shows. */
    data class Ok(val name: String) : SaveImageResult
    data class Err(val code: SaveImageErrorCode) : SaveImageResult
}

/**
 * Turns one inbound socket text message into the reply text (or null for nothing to send).
 *
 * [handle] may be called concurrently, one coroutine per message: image work (frames, saving an image) runs one at
 * a time in arrival order, while tree reads, waits and clipboard writes run alongside it, so a long wait_req never
 * holds up a frame. Cancelling a [handle] call (the socket closed) cancels its wait.
 *
 * [now] is a monotonic clock in ms; [wallClock] stamps `ts`.
 */
class PhoneProtocol(
    private val port: Port,
    private val now: () -> Long = { System.nanoTime() / 1_000_000 },
    private val wallClock: () -> Long = System::currentTimeMillis,
    private val log: (String) -> Unit = {},
) {
    interface Port {
        suspend fun frame(req: FrameRequest): FrameResult
        /** Puts [text] on the clipboard. Returns false if Android refused. */
        suspend fun setClipboard(text: String): Boolean
        /** The accessibility tree, or null when the accessibility service is off. */
        fun tree(): TreeSource? = null
        /** Saves the newest full-resolution screen image to the gallery. */
        suspend fun saveImage(): SaveImageResult = SaveImageResult.Err(SaveImageErrorCode.internal)
    }

    private val imageWork = Mutex() // one frame / saved image at a time: each holds a full-screen bitmap
    private val waits = TreeWait(now)

    suspend fun handle(text: String): String? = when (val msg = Messages.decodeInbound(text)) {
        is FrameRequest -> imageWork.withLock { frame(msg) }
        is ClipboardSet -> Messages.encode(PhoneAck(id = msg.id, ok = guard { port.setClipboard(msg.text) } ?: false))
        is TreeRequest -> tree(msg)
        is WaitRequest -> wait(msg)
        is SaveImageRequest -> imageWork.withLock { saveImage(msg) }
        else -> null
    }

    private suspend fun frame(req: FrameRequest): String {
        val result = guard { port.frame(req) } ?: FrameResult.Err(FrameErrorCode.internal)
        return when (result) {
            is FrameResult.Ok -> runCatching { Messages.encode(result.response.copy(id = req.id)) }
                .getOrElse { Messages.encode(FrameError(id = req.id, err = FrameErrorCode.internal)) }
            is FrameResult.Err -> Messages.encode(FrameError(id = req.id, err = result.code))
        }
    }

    private suspend fun tree(req: TreeRequest): String {
        val src = port.tree() ?: return treeErr(req.id, TreeErrorCode.no_tree)
        val t0 = now()
        val snap = guard {
            val settled = src.activity.awaitQuiet(req.quietMs.toLong(), req.maxSettleMs.toLong())
            snapshot(src.read(), settled)
        } ?: return treeErr(req.id, TreeErrorCode.internal)
        log("tree ${req.id} nodes=${snap.a11y.size} fg=${snap.fg} settled=${snap.settled} total=${now() - t0}ms")
        return encodeOr(req.id) { Messages.encode(TreeResponse.of(req.id, snap)) }
    }

    private suspend fun wait(req: WaitRequest): String {
        val src = port.tree() ?: return treeErr(req.id, TreeErrorCode.no_tree)
        val t0 = now()
        val res = guard {
            val out = waits.await(src, req.text, req.absent, req.timeoutMs.toLong())
            // On a hit, let the screen finish reacting, then answer with the settled tree.
            val snap = if (out.hit) {
                val settled = src.activity.awaitQuiet(req.quietMs.toLong(), req.maxSettleMs.toLong())
                snapshot(src.read(), settled)
            } else snapshot(out.read, src.activity.isQuiet(req.quietMs.toLong()))
            out to snap
        } ?: return treeErr(req.id, TreeErrorCode.internal)
        val (out, snap) = res
        log("wait ${req.id} hit=${out.hit} absent=${req.absent} walks=${out.walks} nodes=${snap.a11y.size} " +
            "settled=${snap.settled} total=${now() - t0}ms")
        return encodeOr(req.id) { Messages.encode(WaitResponse(id = req.id, hit = out.hit, tree = snap)) }
    }

    private suspend fun saveImage(req: SaveImageRequest): String {
        val result = guard { port.saveImage() } ?: SaveImageResult.Err(SaveImageErrorCode.internal)
        val msg = when (result) {
            is SaveImageResult.Ok -> SaveImageResponse(id = req.id, ok = true, name = result.name.take(200))
            is SaveImageResult.Err -> SaveImageResponse(id = req.id, ok = false, err = result.code)
        }
        return Messages.encode(msg)
    }

    private fun snapshot(r: TreeRead, settled: Boolean) =
        TreeSnapshot(ts = wallClock(), w = r.w, h = r.h, a11y = r.a11y, fg = r.fg?.take(Messages.FG_MAX), settled = settled)

    private fun treeErr(id: String, code: TreeErrorCode) = Messages.encode(TreeError(id = id, err = code))

    private inline fun encodeOr(id: String, block: () -> String) =
        runCatching(block).getOrElse { treeErr(id, TreeErrorCode.internal) }

    private inline fun <T> guard(block: () -> T): T? = try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        null
    }
}

/** Gallery file names for saved screens, like the system's own screenshots. */
object ScreenshotName {
    private val fmt = DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss")

    fun of(epochMs: Long, zone: ZoneId = ZoneId.systemDefault()): String =
        "Screenshot_${fmt.format(Instant.ofEpochMilli(epochMs).atZone(zone))}_esp-auto.jpg"
}
