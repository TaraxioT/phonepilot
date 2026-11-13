package pb.core

import java.net.URI
import java.net.URISyntaxException
import java.net.URLDecoder
import java.net.URLEncoder

class PairingException(message: String) : IllegalArgumentException(message)

/**
 * Parsed phone pairing link (contracts/src/api.ts), in either form:
 *  - `https://<worker origin>/pair#r=<rigId>&t=<phoneToken>`: the website's QR, opened from the camera app as an App
 *    Link. The origin is the link's own; r and t sit in the fragment, so the token never reaches a server.
 *  - `phonebridge://pair?u=<urlencoded worker origin>&r=<rigId>&t=<phoneToken>`: the older custom-scheme form.
 * The origin must be https: frames of the user's screen go there.
 */
data class PairingPayload(val origin: String, val rigId: String, val token: String) {

    /** WebSocket URL of this rig's DeviceHub phone socket. The token goes in the Authorization header, never the URL. */
    fun phoneSocketUrl(): String = origin.replaceFirst("http", "ws") + "/ws/phone?rig=" + enc(rigId)

    override fun toString(): String = "PairingPayload(origin=$origin, rigId=$rigId, token=***)"

    /** Whether this link points at [knownOrigin] (the app's built-in website), so it can pair without a confirm step. */
    fun isFrom(knownOrigin: String): Boolean = runCatching { origin == normalizeOrigin(knownOrigin, false) }.getOrDefault(false)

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
            val u = try { URI(uri.trim()) } catch (e: URISyntaxException) { throw PairingException("not a URI") }
            val scheme = u.scheme?.lowercase()
            if (scheme == "https" || scheme == "http") return parseLink(u, allowLoopbackHttp)
            if (SCHEME != scheme || !HOST.equals(u.host, ignoreCase = true)) {
                throw PairingException("not a pairing link")
            }
            val q = params(u.rawQuery ?: "")
            val origin = normalizeOrigin(q["u"] ?: throw PairingException("missing u"), allowLoopbackHttp)
            return payload(origin, q)
        }

        /** `https://<origin>/pair#r=…&t=…`: the origin is everything before the path. */
        private fun parseLink(u: URI, allowLoopbackHttp: Boolean): PairingPayload {
            val path = u.rawPath ?: ""
            if (path != PATH && path != "$PATH/") throw PairingException("not a $PATH link")
            if (u.rawAuthority == null) throw PairingException("link has no host")
            val origin = normalizeOrigin("${u.scheme}://${u.rawAuthority}", allowLoopbackHttp)
            return payload(origin, params(u.rawFragment ?: ""))
        }

        private fun payload(origin: String, q: Map<String, String>): PairingPayload {
            val rig = q["r"]?.takeIf { it.isNotBlank() } ?: throw PairingException("missing r")
            val token = q["t"]?.takeIf { it.isNotBlank() } ?: throw PairingException("missing t")
            return PairingPayload(origin, rig, token)
        }

        private fun normalizeOrigin(raw: String, allowLoopbackHttp: Boolean): String {
            val o = try { URI(raw) } catch (e: URISyntaxException) { throw PairingException("bad origin") }
            if (o.host.isNullOrBlank()) throw PairingException("origin has no host")
            val scheme = o.scheme?.lowercase()
            val loopbackHttp = allowLoopbackHttp && scheme == "http" && o.host.lowercase() in LOOPBACK
            if (scheme != "https" && !loopbackHttp) throw PairingException("origin must be https")
            if (o.rawUserInfo != null) throw PairingException("origin must not carry credentials")
            if (!(o.rawPath.isNullOrEmpty() || o.rawPath == "/") || o.rawQuery != null || o.rawFragment != null) {
                throw PairingException("origin must not have a path, query or fragment")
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
        private fun enc(s: String) = URLEncoder.encode(s, Charsets.UTF_8).replace("+", "%20")
    }
}
