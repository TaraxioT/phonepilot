package pb.core

import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.assertThrows
import org.junit.Test

class PairingPayloadTest {
    private val fixtureUri =
        Fixtures.json("CreateRigResponse.default.json").jsonObject["phonePairingUri"]!!.jsonPrimitive.content

    @Test fun parsesValidUri() {
        val p = PairingPayload.parse(fixtureUri)
        assertEquals("https://esp-auto.example.workers.dev", p.origin)
        assertEquals("rig_02", p.rigId)
        assertEquals("pt_example", p.token)
        assertEquals("wss://esp-auto.example.workers.dev/ws/phone?rig=rig_02", p.phoneSocketUrl())
    }

    @Test fun keepsPortAndEncodesRig() {
        val p = PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fhub.test%3A8443%2F&r=rig%2F1&t=tok")
        assertEquals("https://hub.test:8443", p.origin)
        assertEquals("wss://hub.test:8443/ws/phone?rig=rig%2F1", p.phoneSocketUrl())
    }

    @Test fun rejectsHttpOrigin() {
        assertThrows(PairingException::class.java) {
            PairingPayload.parse("phonebridge://pair?u=http%3A%2F%2Fevil.example&r=rig_02&t=pt")
        }
    }

    @Test fun rejectsWrongScheme() {
        assertThrows(PairingException::class.java) { PairingPayload.parse("https://example.com/pair?u=x&r=y&t=z") }
        assertThrows(PairingException::class.java) { PairingPayload.parse("phonebridge://other?u=https%3A%2F%2Fa.b&r=y&t=z") }
    }

    @Test fun rejectsMissingOrBlankFields() {
        assertThrows(PairingException::class.java) { PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fa.b&r=rig") }
        assertThrows(PairingException::class.java) { PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fa.b&r=&t=x") }
        assertThrows(PairingException::class.java) { PairingPayload.parse("not a uri at all") }
    }

    @Test fun rejectsOriginWithPathOrUserInfo() {
        assertThrows(PairingException::class.java) {
            PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fa.b%2Fapi&r=r&t=t")
        }
        assertThrows(PairingException::class.java) {
            PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2Fu%3Ap%40a.b&r=r&t=t")
        }
    }

    @Test fun loopbackHttpOnlyWhenAllowed() {
        val uri = "phonebridge://pair?u=http%3A%2F%2F127.0.0.1%3A8787&r=rig_1&t=tok"
        assertThrows(PairingException::class.java) { PairingPayload.parse(uri) }
        val p = PairingPayload.parse(uri, allowLoopbackHttp = true)
        assertEquals("http://127.0.0.1:8787", p.origin)
        assertEquals("ws://127.0.0.1:8787/ws/phone?rig=rig_1", p.phoneSocketUrl())
        assertEquals("http://localhost:8787", PairingPayload.parse(uri.replace("127.0.0.1", "localhost"), allowLoopbackHttp = true).origin)
        // Only loopback: a LAN or public host over http is still rejected.
        assertThrows(PairingException::class.java) {
            PairingPayload.parse("phonebridge://pair?u=http%3A%2F%2F192.168.1.5%3A8787&r=r&t=t", allowLoopbackHttp = true)
        }
    }

    // ---- https://<origin>/pair#r=…&t=… (the website's QR, opened as an App Link) ----

    private val fixtureLink =
        Fixtures.json("CreateRigResponse.default.json").jsonObject["pairingLink"]!!.jsonPrimitive.content

    @Test fun parsesPairingLinkFixture() {
        val p = PairingPayload.parse(fixtureLink)
        assertEquals("https://esp-auto.example.workers.dev", p.origin)
        assertEquals("rig_02", p.rigId)
        assertEquals("tok", p.token)
    }

    @Test fun linkTakesOriginFromItselfAndFieldsFromFragment() {
        val p = PairingPayload.parse("HTTPS://Hub.Test:8443/pair/#r=rig%2F1&t=a%2Bb")
        assertEquals("https://hub.test:8443", p.origin)
        assertEquals("rig/1", p.rigId)
        assertEquals("a+b", p.token)
        assertEquals("https://hub.test", PairingPayload.parse("https://hub.test:443/pair#r=r&t=t").origin)
    }

    @Test fun linkRejectsOtherPathsMissingFragmentAndCredentials() {
        assertThrows(PairingException::class.java) { PairingPayload.parse("https://hub.test/pairing#r=r&t=t") }
        assertThrows(PairingException::class.java) { PairingPayload.parse("https://hub.test/x/pair#r=r&t=t") }
        assertThrows(PairingException::class.java) { PairingPayload.parse("https://hub.test/pair") }
        assertThrows(PairingException::class.java) { PairingPayload.parse("https://hub.test/pair?r=r&t=t") } // never the query
        assertThrows(PairingException::class.java) { PairingPayload.parse("https://hub.test/pair#r=r") }
        assertThrows(PairingException::class.java) { PairingPayload.parse("https://u:p@hub.test/pair#r=r&t=t") }
    }

    @Test fun linkOverHttpOnlyForLoopbackInDebug() {
        val link = "http://127.0.0.1:8787/pair#r=rig_1&t=tok"
        assertThrows(PairingException::class.java) { PairingPayload.parse(link) }
        assertEquals("http://127.0.0.1:8787", PairingPayload.parse(link, allowLoopbackHttp = true).origin)
        assertThrows(PairingException::class.java) { PairingPayload.parse("http://evil.example/pair#r=r&t=t", allowLoopbackHttp = true) }
    }

    @Test fun knownOriginIsMatchedExactly() {
        val known = "https://esp-auto.mathew.workers.dev"
        assertTrue(PairingPayload.parse("https://esp-auto.mathew.workers.dev/pair#r=r&t=t").isFrom(known))
        assertTrue(PairingPayload.parse("phonebridge://pair?u=https%3A%2F%2FESP-AUTO.mathew.workers.dev%2F&r=r&t=t").isFrom(known))
        assertFalse(PairingPayload.parse("https://esp-auto.mathew.workers.dev.evil.example/pair#r=r&t=t").isFrom(known))
        assertFalse(PairingPayload.parse("https://esp-auto.mathew.workers.dev:8443/pair#r=r&t=t").isFrom(known))
        assertFalse(PairingPayload.parse("http://127.0.0.1:8787/pair#r=r&t=t", allowLoopbackHttp = true).isFrom(known))
    }
}
