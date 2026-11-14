package pb.core

import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class PairingPayloadTest {
    private fun field(fixture: String, key: String) = Fixtures.json(fixture).jsonObject[key]!!.jsonPrimitive.content

    // ---- new forms (phones first): p = phone id ----

    @Test fun `the new pairing link fixture links the phone`() {
        val p = PairingPayload.parse(field("CreatePhoneResponse.default.json", "pairingLink"))
        assertEquals("https://esp-auto.mathew.workers.dev", p.origin)
        assertEquals("ph_01", p.phoneId)
        assertEquals("ttttttttttttttttttttttttttttttttttttttttttt", p.token)
    }

    @Test fun `the new phonebridge URI fixture gives the same link`() {
        val link = PairingPayload.parse(field("CreatePhoneResponse.default.json", "pairingLink"))
        val uri = PairingPayload.parse(field("CreatePhoneResponse.default.json", "phonePairingUri"))
        assertEquals(link, uri)
    }

    @Test fun `the phone socket carries no rig id, the token says who the phone is`() {
        val p = PairingPayload.parse("https://esp-auto.mathew.workers.dev/pair#p=ph_01&t=tok")
        assertEquals("wss://esp-auto.mathew.workers.dev/ws/phone", p.phoneSocketUrl())
        assertEquals("wss://hub.test:8443/ws/phone",
            PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fhub.test%3A8443%2F&p=ph&t=tok").phoneSocketUrl())
        assertEquals("ws://127.0.0.1:8787/ws/phone",
            PairingPayload.parse("http://127.0.0.1:8787/pair#p=ph&t=tok", allowLoopbackHttp = true).phoneSocketUrl())
    }

    // ---- old forms: r = rig id, still accepted; the phone id is learned from /app/status ----

    @Test fun `old r= links are still accepted, without a phone id`() {
        for (key in listOf("pairingLink", "phonePairingUri")) {
            val p = PairingPayload.parse(field("AddPhoneResponse.default.json", key))
            assertEquals("https://esp-auto.example.workers.dev", p.origin)
            assertNull(p.phoneId)
            assertEquals("pt_example", p.token)
        }
        assertEquals("tok", PairingPayload.parse(field("CreateRigResponse.default.json", "pairingLink")).token)
    }

    @Test fun `a link with both p and r keeps the phone id`() {
        assertEquals("ph_9", PairingPayload.parse("https://a.test/pair#r=rig&p=ph_9&t=t").phoneId)
    }

    @Test fun `fields decode from the fragment and the origin is normalised`() {
        val p = PairingPayload.parse("HTTPS://Hub.Test:8443/pair/#p=ph%2F1&t=a%2Bb")
        assertEquals("https://hub.test:8443", p.origin)
        assertEquals("ph/1", p.phoneId)
        assertEquals("a+b", p.token)
        assertEquals("https://hub.test", PairingPayload.parse("https://hub.test:443/pair#p=p&t=t").origin)
    }

    @Test fun `bad links are refused`() {
        listOf(
            "not a uri at all",
            "https://example.com/pair?u=x&p=y&t=z",            // never the query
            "https://hub.test/pairing#p=p&t=t",
            "https://hub.test/x/pair#p=p&t=t",
            "https://hub.test/pair",
            "https://hub.test/pair#p=p",                         // no token
            "https://hub.test/pair#t=t",                         // neither p nor r
            "https://hub.test/pair#p=&r=&t=t",
            "https://u:p@hub.test/pair#p=p&t=t",
            "phonebridge://other?u=https%3A%2F%2Fa.b&p=y&t=z",
            "phonebridge://pair?p=y&t=z",                        // no server
            "phonebridge://pair?u=http%3A%2F%2Fevil.example&p=p&t=t", // http
            "phonebridge://pair?u=https%3A%2F%2Fa.b%2Fapi&p=p&t=t",   // origin with a path
            "phonebridge://pair?u=https%3A%2F%2Fu%3Ap%40a.b&p=p&t=t", // origin with credentials
            "http://evil.example/pair#p=p&t=t",
        ).forEach { bad -> assertThrows(bad, PairingException::class.java) { PairingPayload.parse(bad, allowLoopbackHttp = true) } }
    }

    @Test fun `loopback http only in debug builds`() {
        val uri = "phonebridge://pair?u=http%3A%2F%2F127.0.0.1%3A8787&p=ph_1&t=tok"
        assertThrows(PairingException::class.java) { PairingPayload.parse(uri) }
        assertEquals("http://127.0.0.1:8787", PairingPayload.parse(uri, allowLoopbackHttp = true).origin)
        assertThrows(PairingException::class.java) {
            PairingPayload.parse("phonebridge://pair?u=http%3A%2F%2F192.168.1.5%3A8787&p=p&t=t", allowLoopbackHttp = true)
        }
    }

    @Test fun `the token never shows in toString`() {
        assertFalse(PairingPayload.parse("https://a.test/pair#p=ph&t=secret_token").toString().contains("secret_token"))
    }

    // ---- the own-origin rule (no confirm dialog for our own server) ----

    private val builtIn = "https://esp-auto.mathew.workers.dev"

    @Test fun `links from the built-in server link without asking, by App Link or phonebridge`() {
        val appLink = PairingPayload.parse("https://esp-auto.mathew.workers.dev/pair#p=ph_1&t=t1")
        val custom = PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2FESP-AUTO.mathew.workers.dev%2F&p=ph_1&t=t1")
        assertEquals(PairingTrust.Decision.LINK, PairingTrust.decide(appLink, builtIn, null))
        assertEquals(PairingTrust.Decision.LINK, PairingTrust.decide(custom, builtIn, null))
        // Also when it replaces another phone link on the same server: only our server mints working tokens.
        val other = PairingPayload.parse("https://esp-auto.mathew.workers.dev/pair#p=ph_2&t=t2")
        assertEquals(PairingTrust.Decision.LINK, PairingTrust.decide(other, builtIn, appLink))
    }

    @Test fun `links from the server this phone is already linked to link without asking`() {
        val current = PairingPayload.parse("https://my-own.example/pair#p=ph_1&t=t1")
        val next = PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fmy-own.example&p=ph_1&t=t2")
        assertEquals(PairingTrust.Decision.LINK, PairingTrust.decide(next, builtIn, current))
    }

    @Test fun `unknown origins ask first`() {
        val evil = PairingPayload.parse("https://esp-auto.mathew.workers.dev.evil.example/pair#p=p&t=t")
        assertEquals(PairingTrust.Decision.CONFIRM, PairingTrust.decide(evil, builtIn, null))
        assertEquals(PairingTrust.Decision.CONFIRM, PairingTrust.decide(PairingPayload.parse("https://esp-auto.mathew.workers.dev:8443/pair#p=p&t=t"), builtIn, null))
        val current = PairingPayload.parse("https://esp-auto.mathew.workers.dev/pair#p=ph_1&t=t1")
        assertEquals(PairingTrust.Decision.CONFIRM, PairingTrust.decide(PairingPayload.parse("https://other.example/pair#p=p&t=t"), builtIn, current))
        assertEquals(PairingTrust.Decision.CONFIRM,
            PairingTrust.decide(PairingPayload.parse("http://127.0.0.1:8787/pair#p=p&t=t", allowLoopbackHttp = true), builtIn, null))
    }

    @Test fun `scanning this phone's own code again does nothing`() {
        val current = PairingPayload.parse("https://esp-auto.mathew.workers.dev/pair#p=ph_1&t=t1")
        val again = PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fesp-auto.mathew.workers.dev&p=ph_1&t=t1")
        assertEquals(PairingTrust.Decision.ALREADY_LINKED, PairingTrust.decide(again, builtIn, current))
        assertTrue(again.sameLink(current))
    }
}
