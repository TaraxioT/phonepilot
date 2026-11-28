package pb.core

import java.net.URI
import java.net.URISyntaxException
import java.net.URLDecoder

class PairingException(message: String) : IllegalArgumentException(message)

/**
 * A phone's link to Phonepilot (contracts/src/api.ts "Pairing link"), parsed from any of these forms:
 *  - `https://<origin>/pair#p=<phoneId>&t=<phoneToken>`: the computer's QR, opened from the camera app as an App Link.
 *    The origin is the link's own; p and t sit in the fragment, so the token never reaches a server.
 *  - `phonebridge://pair?u=<urlencoded origin>&p=<phoneId>&t=<phoneToken>`: the custom-scheme form.
 *  - The older `r=<rigId>` forms of both. The server resolves the phone by its token, so r is ignored ([phoneId] is
 *    then null until GET /app/status says who this phone is).
 *
 * The token identifies the phone; nothing else is ever sent with it. The origin must be https: the screen goes there.
 */
data class PairingPayload(val origin: String, val phoneId: String?, val token: String) {

    /** The phone socket. The token goes in the Authorization header, never the URL; the server finds the hub. */
    fun phoneSocketUrl(): String = origin.replaceFirst("http", "ws") + "/ws/phone"

    override fun toString(): String = "PairingPayload(origin=$origin, phoneId=$phoneId, token=***)"

    /** Whether this link points at [knownOrigin]. */
    fun isFrom(knownOrigin: String?): Boolean =
        knownOrigin != null && runCatching { origin == normalizeOrigin(knownOrigin, true) }.getOrDefault(false)

    /** The same phone on the same server (re-scanning its own code). */
    fun sameLink(other: PairingPayload?): Boolean = other != null && other.origin == origin && other.token == token

    companion object {
        const val SCHEME = "phonebridge"
        const val HOST = "pair"
        const val PATH = "/pair"

        private val LOOPBACK = setOf("127.0.0.1", "localhost", "[::1]")

        /**
         * [allowLoopbackHttp] (debug builds only) also accepts `http://127.0.0.1|localhost[:port]`, for
         * `wrangler dev` reached through `adb reverse`.
         */
        fun parse(uri: String, allowLoopbackHttp: Boolean = false): PairingPayload {
            val u = try { URI(uri.trim()) } catch (e: URISyntaxException) { throw PairingException("not a link") }
            val scheme = u.scheme?.lowercase()
            if (scheme == "https" || scheme == "http") return parseLink(u, allowLoopbackHttp)
            if (SCHEME != scheme || !HOST.equals(u.host, ignoreCase = true)) throw PairingException("not a PhoneBridge link")
            val q = params(u.rawQuery ?: "")
            val origin = normalizeOrigin(q["u"] ?: throw PairingException("the link has no server"), allowLoopbackHttp)
            return payload(origin, q)
        }

        /** `https://<origin>/pair#p=…&t=…`: the origin is everything before the path. */
        private fun parseLink(u: URI, allowLoopbackHttp: Boolean): PairingPayload {
            val path = u.rawPath ?: ""
            if (path != PATH && path != "$PATH/") throw PairingException("not a $PATH link")
            if (u.rawAuthority == null) throw PairingException("the link has no server")
            val origin = normalizeOrigin("${u.scheme}://${u.rawAuthority}", allowLoopbackHttp)
            return payload(origin, params(u.rawFragment ?: ""))
        }

        private fun payload(origin: String, q: Map<String, String>): PairingPayload {
            val token = q["t"]?.takeIf { it.isNotBlank() } ?: throw PairingException("the link is incomplete")
            val phone = q["p"]?.takeIf { it.isNotBlank() }
            val rig = q["r"]?.takeIf { it.isNotBlank() }
            if (phone == null && rig == null) throw PairingException("the link is incomplete")
            return PairingPayload(origin, phone, token)
        }

        internal fun normalizeOrigin(raw: String, allowLoopbackHttp: Boolean): String {
            val o = try { URI(raw.trim()) } catch (e: URISyntaxException) { throw PairingException("bad server address") }
            if (o.host.isNullOrBlank()) throw PairingException("the server address has no host")
            val scheme = o.scheme?.lowercase()
            val loopbackHttp = allowLoopbackHttp && scheme == "http" && o.host.lowercase() in LOOPBACK
            if (scheme != "https" && !loopbackHttp) throw PairingException("the server must use https")
            if (o.rawUserInfo != null) throw PairingException("the server address must not carry a password")
            if (!(o.rawPath.isNullOrEmpty() || o.rawPath == "/") || o.rawQuery != null || o.rawFragment != null) {
                throw PairingException("the server address must not have a path")
            }
            val port = if (o.port == -1 || (scheme == "https" && o.port == 443)) "" else ":${o.port}"
            return "$scheme://${o.host.lowercase()}$port"
        }

        private fun params(raw: String): Map<String, String> = raw.split('&').filter { it.isNotEmpty() }.associate { part ->
            val i = part.indexOf('=')
            val k = if (i < 0) part else part.substring(0, i)
            val v = if (i < 0) "" else part.substring(i + 1)
            dec(k) to dec(v)
        }

        private fun dec(s: String) = URLDecoder.decode(s, Charsets.UTF_8)
    }
}

/**
 * Whether a link may link this phone without a confirm dialog (contracts/src/api.ts, decision D-3): only our own server
 * can mint a token that works, so a link whose origin is the built-in server, or the server this phone is already
 * linked to, links at once, whichever way it arrived (App Link, phonebridge://, or the in-app scanner). Any other
 * origin asks first, since the screen goes wherever the phone is linked.
 */
object PairingTrust {
    enum class Decision {
        /** The link is this phone's current link: nothing to do. */
        ALREADY_LINKED,
        LINK,
        CONFIRM,
    }

    fun decide(link: PairingPayload, builtInOrigin: String, current: PairingPayload?): Decision = when {
        link.sameLink(current) -> Decision.ALREADY_LINKED
        link.isFrom(builtInOrigin) || link.isFrom(current?.origin) -> Decision.LINK
        else -> Decision.CONFIRM
    }
}
