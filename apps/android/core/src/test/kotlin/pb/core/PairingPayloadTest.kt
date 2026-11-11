package pb.core

import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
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
}
