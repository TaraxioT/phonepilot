@file:Suppress("PropertyName", "EnumEntryName")

package pb.core

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive

// Worker ⇄ phone app messages: a Kotlin mirror of contracts/src/phone.ts (zod is the source of truth;
// MessagesTest checks these against contracts/fixtures). Every message carries its `t` discriminator.

@Serializable enum class Platform { ios, android }

@Serializable
data class OcrBox(val text: String, val x: Double, val y: Double, val w: Double, val h: Double, val conf: Double)

@Serializable
data class A11yNode(
    val id: String,
    val text: String? = null,
    val desc: String? = null,
    val cls: String,
    val clickable: Boolean,
    val editable: Boolean,
    val x: Double, val y: Double, val w: Double, val h: Double,
)

@Serializable data class Screen(val w: Int, val h: Int)
@Serializable data class Caps(val ocr: Boolean, val a11y: Boolean, val findPointer: Boolean, val clipboard: Boolean)

@Serializable
data class PhoneHello(
    val t: String = "hello",
    val role: String = "phone",
    val platform: Platform,
    val appVer: String,
    val osVer: String,
    val screen: Screen,
    val caps: Caps,
)

@Serializable data class FindPointer(val rgb: List<Int>, val tolerance: Int)

@Serializable
data class FrameRequest(
    val t: String = "frame_req",
    val id: String,
    val maxSide: Int = 1024,
    val quality: Double = 0.7,
    val ocr: Boolean = true,
    /** Default true since 34d7229: screen-share protection can blank an app's pixels but not its accessibility tree. */
    val a11y: Boolean = true,
    val settleMs: Int = 300,
    val findPointer: FindPointer? = null,
)

@Serializable data class Pointer(val x: Double, val y: Double)

@Serializable
data class FrameResponse(
    val t: String = "frame",
    val id: String,
    val ts: Long,
    val w: Int,
    val h: Int,
    val jpegB64: String,
    val ocr: List<OcrBox>,
    val a11y: List<A11yNode>? = null,
    val pointer: Pointer? = null,
    /** Foreground app package, when known. */
    val fg: String? = null,
    /** True when the image is blank because the foreground app hides itself from screen sharing. */
    val hidden: Boolean? = null,
)

@Serializable enum class FrameErrorCode { not_broadcasting, too_large, internal }

@Serializable data class FrameError(val t: String = "frame_err", val id: String, val err: FrameErrorCode)

/** Android only: put [text] on the clipboard, then ack, so the bridge can paste it with Ctrl+V. */
@Serializable data class ClipboardSet(val t: String = "clipboard_set", val id: String, val text: String)

@Serializable data class PhoneAck(val t: String = "ack", val id: String, val ok: Boolean)

object Messages {
    /** Max JPEG payload in bytes (MAX_JPEG_BYTES). */
    const val MAX_JPEG_BYTES = 512 * 1024
    const val CLIPBOARD_MAX = 4000
    /** Keep-alive text the phone sends every 20 s; the DeviceHub auto-replies "pong". */
    const val PING = "ping"
    const val PONG = "pong"
    /** Liveness pings every 10 s; no answer within 8 s means the socket is dead (see Liveness). */
    const val PING_INTERVAL_MS = 10_000L
    const val PONG_TIMEOUT_MS = 8_000L

    val json = Json {
        encodeDefaults = true // `t` and option defaults always go on the wire
        explicitNulls = false // zod `.optional()` rejects null, so absent optionals are omitted
        ignoreUnknownKeys = true // zod objects strip unknown keys
    }

    /** Messages the Worker sends to the phone. Returns null for anything else ("pong", unknown or invalid). */
    fun decodeInbound(text: String): Any? = runCatching {
        val obj = json.parseToJsonElement(text) as? JsonObject ?: return null
        when (obj["t"]?.jsonPrimitive?.content) {
            "frame_req" -> json.decodeFromJsonElement(FrameRequest.serializer(), obj)
            "clipboard_set" -> json.decodeFromJsonElement(ClipboardSet.serializer(), obj)
            else -> null
        }?.also(::validate)
    }.getOrNull()

    fun encode(msg: PhoneHello) = enc(PhoneHello.serializer(), validate(msg))
    fun encode(msg: FrameResponse) = enc(FrameResponse.serializer(), validate(msg))
    fun encode(msg: FrameError) = enc(FrameError.serializer(), msg)
    fun encode(msg: PhoneAck) = enc(PhoneAck.serializer(), msg)

    private fun <T> enc(s: KSerializer<T>, v: T) = json.encodeToString(s, v)

    /** The zod refinements kotlinx.serialization can't express. Throws IllegalArgumentException. */
    fun <T> validate(m: T): T {
        when (m) {
            is FrameRequest -> {
                require(m.t == "frame_req")
                require(m.maxSide in 256..1600) { "maxSide" }
                require(m.quality in 0.3..0.95) { "quality" }
                require(m.settleMs in 0..3000) { "settleMs" }
                m.findPointer?.let { require(it.rgb.size == 3 && it.tolerance <= 128) { "findPointer" } }
            }
            is ClipboardSet -> {
                require(m.t == "clipboard_set")
                require(m.text.length <= CLIPBOARD_MAX) { "clipboard text too long" }
            }
            is PhoneHello -> require(m.t == "hello" && m.role == "phone")
            is FrameResponse -> {
                require(m.t == "frame")
                m.ocr.forEach { require(norm(it.x, it.y, it.w, it.h) && it.conf in 0.0..1.0) { "ocr box out of range" } }
                m.a11y?.forEach { require(norm(it.x, it.y, it.w, it.h)) { "a11y node out of range" } }
                m.pointer?.let { require(norm(it.x, it.y)) { "pointer out of range" } }
            }
        }
        return m
    }

    private fun norm(vararg v: Double) = v.all { it in 0.0..1.0 }
}
