package pb.core

import kotlinx.coroutines.CancellationException

sealed interface FrameResult {
    /** [response]'s `id` is replaced with the request's id. */
    data class Ok(val response: FrameResponse) : FrameResult
    data class Err(val code: FrameErrorCode) : FrameResult
}

/** Turns one inbound socket text message into the reply text (or null for nothing to send). */
class PhoneProtocol(private val port: Port) {
    interface Port {
        suspend fun frame(req: FrameRequest): FrameResult
        /** Puts [text] on the clipboard. Returns false if Android refused. */
        suspend fun setClipboard(text: String): Boolean
    }

    suspend fun handle(text: String): String? = when (val msg = Messages.decodeInbound(text)) {
        is FrameRequest -> frame(msg)
        is ClipboardSet -> Messages.encode(PhoneAck(id = msg.id, ok = guard { port.setClipboard(msg.text) } ?: false))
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

    private inline fun <T> guard(block: () -> T): T? = try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        null
    }
}
