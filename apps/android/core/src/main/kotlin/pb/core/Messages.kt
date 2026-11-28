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
    /** Present only on checkable nodes (checkboxes, switches, selectable photos): its checked state. */
    val checked: Boolean? = null,
    /** true when selected (tabs, chips, picked items); absent otherwise. */
    val selected: Boolean? = null,
    /** true when the node has input focus; absent otherwise. */
    val focused: Boolean? = null,
    /** true when the node is disabled; absent otherwise. */
    val disabled: Boolean? = null,
)

@Serializable data class Screen(val w: Int, val h: Int)
@Serializable
data class Caps(
    val ocr: Boolean,
    val a11y: Boolean,
    val findPointer: Boolean,
    val clipboard: Boolean,
    /** Answers tree_req / wait_req and settles frames on accessibility events (quietMs). */
    val events: Boolean = false,
    /** Answers save_image_req. */
    val saveImage: Boolean = false,
    /** Answers launch_req: opens an app by name itself. */
    val launch: Boolean = false,
    /** Answers wake_req and sends `state` messages: it can turn its own screen on and keep it on. */
    val wake: Boolean = false,
)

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
    /** Event-driven settle: capture once no accessibility event arrived for quietMs (0 = the fixed settleMs). */
    val quietMs: Int = 0,
    /** Upper bound for the quietMs settle, from the request's arrival. */
    val maxSettleMs: Int = 1500,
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

// ── Tree-first observation and phone-side waits (caps.events): no image is captured. ──

/** The accessibility tree only. [w]/[h] = screen px; node boxes are normalised as in frames. */
@Serializable
data class TreeSnapshot(
    val ts: Long,
    val w: Int,
    val h: Int,
    val a11y: List<A11yNode>,
    val fg: String? = null,
    /** False when maxSettleMs ran out while the UI was still changing. */
    val settled: Boolean,
)

@Serializable
data class TreeRequest(
    val t: String = "tree_req",
    val id: String,
    val quietMs: Int = 150,
    val maxSettleMs: Int = 1500,
)

/** zod: TreeSnapshot.extend({ t: "tree", id }) — flat on the wire. */
@Serializable
data class TreeResponse(
    val t: String = "tree",
    val id: String,
    val ts: Long,
    val w: Int,
    val h: Int,
    val a11y: List<A11yNode>,
    val fg: String? = null,
    val settled: Boolean,
) {
    val snapshot get() = TreeSnapshot(ts = ts, w = w, h = h, a11y = a11y, fg = fg, settled = settled)

    companion object {
        fun of(id: String, s: TreeSnapshot) = TreeResponse(id = id, ts = s.ts, w = s.w, h = s.h, a11y = s.a11y, fg = s.fg, settled = s.settled)
    }
}

/** Wait until a node's text or description contains [text] (or, with [absent], until none does). */
@Serializable
data class WaitRequest(
    val t: String = "wait_req",
    val id: String,
    val quietMs: Int = 150,
    val maxSettleMs: Int = 1500,
    val text: String,
    val absent: Boolean = false,
    val timeoutMs: Int = 10_000,
)

/** hit = false: timeoutMs ran out and [tree] is the last tree read. */
@Serializable data class WaitResponse(val t: String = "wait", val id: String, val hit: Boolean, val tree: TreeSnapshot)

@Serializable enum class TreeErrorCode { no_tree, internal }

/** no_tree = the accessibility service is off. */
@Serializable data class TreeError(val t: String = "tree_err", val id: String, val err: TreeErrorCode)

@Serializable data class SaveImageRequest(val t: String = "save_image_req", val id: String)

@Serializable enum class SaveImageErrorCode { not_broadcasting, internal }

@Serializable
data class SaveImageResponse(
    val t: String = "save_image",
    val id: String,
    val ok: Boolean,
    /** File name as the gallery shows it, when ok. */
    val name: String? = null,
    val err: SaveImageErrorCode? = null,
)

// ── Opening apps directly (caps.launch) ──

/** Opens an app by its launcher label (case-insensitive; exact, then prefix, then contains) or by package name. */
@Serializable data class LaunchRequest(val t: String = "launch_req", val id: String, val name: String)

@Serializable data class LaunchCandidate(val label: String, val pkg: String)

/** not_found: no launcher app matches · ambiguous: several match equally well (see candidates) · internal. */
@Serializable enum class LaunchErrorCode { not_found, ambiguous, internal }

@Serializable
data class LaunchResponse(
    val t: String = "launch",
    val id: String,
    val ok: Boolean,
    /** The app that was opened, when ok. */
    val pkg: String? = null,
    val label: String? = null,
    val err: LaunchErrorCode? = null,
    val candidates: List<LaunchCandidate>? = null,
)

// ── Unattended phones (caps.wake): screen state and waking ──

/**
 * phone → hub, right after the hello and on every change. screenOn = the display is interactive; locked = the lock
 * screen is up (also while the unlock prompt shows); secure = a PIN / pattern / password is set.
 * (pb.app has its own PhoneState for the UI; app code names this one pb.core.PhoneState.)
 */
@Serializable
data class PhoneState(val t: String = "state", val screenOn: Boolean, val locked: Boolean, val secure: Boolean? = null)

/**
 * hub → phone: screen on, unlock prompt up when locked, and keep the screen on until keepAwakeS after this (0 = release).
 * [wake] false = keep-awake only: move the deadline and change nothing else (no screen on, no unlock prompt). Absent =
 * true, so older hubs keep working.
 */
@Serializable data class WakeRequest(val t: String = "wake_req", val id: String, val keepAwakeS: Int = 120, val wake: Boolean = true)

/** How a wake_req ended. */
@Serializable
data class WakeResponse(val t: String = "wake", val id: String, val ok: Boolean, val screenOn: Boolean, val locked: Boolean)

object Messages {
    /** Max JPEG payload in bytes (MAX_JPEG_BYTES). */
    const val MAX_JPEG_BYTES = 512 * 1024
    const val CLIPBOARD_MAX = 4000
    const val WAIT_TEXT_MAX = 200
    const val WAIT_TIMEOUT_MAX = 60_000
    const val FG_MAX = 200
    const val LAUNCH_NAME_MAX = 100
    const val LABEL_MAX = 100
    const val PKG_MAX = 200
    const val CANDIDATES_MAX = 8
    const val KEEP_AWAKE_MAX_S = 3600
    /** Keep-alive text the phone sends every 10 s (PING_INTERVAL_MS); the DeviceHub auto-replies "pong". */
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
            "tree_req" -> json.decodeFromJsonElement(TreeRequest.serializer(), obj)
            "wait_req" -> json.decodeFromJsonElement(WaitRequest.serializer(), obj)
            "save_image_req" -> json.decodeFromJsonElement(SaveImageRequest.serializer(), obj)
            "launch_req" -> json.decodeFromJsonElement(LaunchRequest.serializer(), obj)
            "wake_req" -> json.decodeFromJsonElement(WakeRequest.serializer(), obj)
            else -> null
        }?.also(::validate)
    }.getOrNull()

    fun encode(msg: PhoneHello) = enc(PhoneHello.serializer(), validate(msg))
    fun encode(msg: FrameResponse) = enc(FrameResponse.serializer(), validate(msg))
    fun encode(msg: FrameError) = enc(FrameError.serializer(), msg)
    fun encode(msg: PhoneAck) = enc(PhoneAck.serializer(), msg)
    fun encode(msg: TreeResponse) = enc(TreeResponse.serializer(), validate(msg))
    fun encode(msg: WaitResponse) = enc(WaitResponse.serializer(), validate(msg))
    fun encode(msg: TreeError) = enc(TreeError.serializer(), msg)
    fun encode(msg: SaveImageResponse) = enc(SaveImageResponse.serializer(), validate(msg))
    fun encode(msg: LaunchResponse) = enc(LaunchResponse.serializer(), validate(msg))
    fun encode(msg: PhoneState) = enc(PhoneState.serializer(), validate(msg))
    fun encode(msg: WakeResponse) = enc(WakeResponse.serializer(), validate(msg))

    private fun <T> enc(s: KSerializer<T>, v: T) = json.encodeToString(s, v)

    /** The zod refinements kotlinx.serialization can't express. Throws IllegalArgumentException. */
    fun <T> validate(m: T): T {
        when (m) {
            is FrameRequest -> {
                require(m.t == "frame_req")
                require(m.maxSide in 256..1600) { "maxSide" }
                require(m.quality in 0.3..0.95) { "quality" }
                require(m.settleMs in 0..3000) { "settleMs" }
                require(m.quietMs in 0..1000) { "quietMs" }
                require(m.maxSettleMs in 0..5000) { "maxSettleMs" }
                m.findPointer?.let { require(it.rgb.size == 3 && it.tolerance <= 128) { "findPointer" } }
            }
            is ClipboardSet -> {
                require(m.t == "clipboard_set")
                require(m.text.length <= CLIPBOARD_MAX) { "clipboard text too long" }
            }
            is TreeRequest -> {
                require(m.t == "tree_req")
                settle(m.quietMs, m.maxSettleMs)
            }
            is WaitRequest -> {
                require(m.t == "wait_req")
                settle(m.quietMs, m.maxSettleMs)
                require(m.text.length in 1..WAIT_TEXT_MAX) { "text" }
                require(m.timeoutMs in 0..WAIT_TIMEOUT_MAX) { "timeoutMs" }
            }
            is SaveImageRequest -> require(m.t == "save_image_req")
            is TreeResponse -> {
                require(m.t == "tree")
                validate(m.snapshot)
            }
            is WaitResponse -> {
                require(m.t == "wait")
                validate(m.tree)
            }
            is TreeSnapshot -> {
                m.a11y.forEach { require(norm(it.x, it.y, it.w, it.h)) { "a11y node out of range" } }
                m.fg?.let { require(it.length <= FG_MAX) { "fg too long" } }
            }
            is SaveImageResponse -> {
                require(m.t == "save_image")
                m.name?.let { require(it.length <= 200) { "name too long" } }
            }
            is LaunchRequest -> {
                require(m.t == "launch_req")
                require(m.name.length in 1..LAUNCH_NAME_MAX) { "name" }
            }
            is LaunchResponse -> {
                require(m.t == "launch")
                m.pkg?.let { require(it.length <= PKG_MAX) { "pkg too long" } }
                m.label?.let { require(it.length <= LABEL_MAX) { "label too long" } }
                m.candidates?.let { c ->
                    require(c.size <= CANDIDATES_MAX) { "too many candidates" }
                    c.forEach { require(it.label.length <= LABEL_MAX && it.pkg.length <= PKG_MAX) { "candidate too long" } }
                }
            }
            is WakeRequest -> {
                require(m.t == "wake_req")
                require(m.keepAwakeS in 0..KEEP_AWAKE_MAX_S) { "keepAwakeS" }
            }
            is PhoneState -> require(m.t == "state")
            is WakeResponse -> require(m.t == "wake")
            is PhoneHello -> require(m.t == "hello" && m.role == "phone")
            is FrameResponse -> {
                require(m.t == "frame")
                m.ocr.forEach { require(norm(it.x, it.y, it.w, it.h) && it.conf in 0.0..1.0) { "ocr box out of range" } }
                m.a11y?.forEach { require(norm(it.x, it.y, it.w, it.h)) { "a11y node out of range" } }
                m.pointer?.let { require(norm(it.x, it.y)) { "pointer out of range" } }
                m.fg?.let { require(it.length <= FG_MAX) { "fg too long" } }
            }
        }
        return m
    }

    private fun settle(quietMs: Int, maxSettleMs: Int) {
        require(quietMs in 0..1000) { "quietMs" }
        require(maxSettleMs in 0..5000) { "maxSettleMs" }
    }

    private fun norm(vararg v: Double) = v.all { it in 0.0..1.0 }
}
