package pb.core

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MessagesTest {
    /** Every phone-socket message type, encoded by us or decoded by us, against the golden fixtures. */
    @Test fun messagesRoundTripFixtures() {
        val cases = listOf(
            "PhoneHello.android.json" to PhoneHello.serializer(),
            "PhoneHello.ios.json" to PhoneHello.serializer(),
            "FrameRequest.default.json" to FrameRequest.serializer(),
            "FrameRequest.find_pointer.json" to FrameRequest.serializer(),
            "FrameResponse.android.json" to FrameResponse.serializer(),
            "FrameResponse.ios.json" to FrameResponse.serializer(),
            "FrameError.not_broadcasting.json" to FrameError.serializer(),
            "ClipboardSet.default.json" to ClipboardSet.serializer(),
            "PhoneAck.default.json" to PhoneAck.serializer(),
        )
        for ((name, ser) in cases) {
            @Suppress("UNCHECKED_CAST")
            val s = ser as kotlinx.serialization.KSerializer<Any>
            val decoded = Messages.json.decodeFromString(s, Fixtures.text(name))
            val reencoded = Json.parseToJsonElement(Messages.json.encodeToString(s, decoded))
            assertEquals(name, Fixtures.dropNulls(Fixtures.json(name)), Fixtures.dropNulls(reencoded))
        }
    }

    @Test fun decodesInboundByType() {
        val req = Messages.decodeInbound(Fixtures.text("FrameRequest.find_pointer.json"))
        assertTrue(req is FrameRequest)
        req as FrameRequest
        assertEquals(listOf(0, 255, 0), req.findPointer!!.rgb)
        assertEquals(40, req.findPointer!!.tolerance)

        val clip = Messages.decodeInbound(Fixtures.text("ClipboardSet.default.json"))
        assertEquals("Grüße 👋", (clip as ClipboardSet).text)
    }

    @Test fun frameRequestAppliesContractDefaults() {
        val req = Messages.decodeInbound("""{"t":"frame_req","id":"x"}""") as FrameRequest
        assertEquals(FrameRequest(id = "x", maxSide = 1024, quality = 0.7, ocr = true, a11y = false, settleMs = 300), req)
    }

    @Test fun rejectsInvalidFixtures() {
        for (name in listOf("FrameRequest.maxside_too_big.json", "ClipboardSet.too_long.json")) {
            assertNull(name, Messages.decodeInbound(Fixtures.text("invalid/$name")))
        }
        assertTrue(runCatching { Messages.validate(Messages.json.decodeFromString(PhoneHello.serializer(), Fixtures.text("invalid/PhoneHello.bad_platform.json"))) }.isFailure)
        assertTrue(runCatching { Messages.validate(Messages.json.decodeFromString(FrameResponse.serializer(), Fixtures.text("invalid/FrameResponse.ocr_out_of_range.json"))) }.isFailure)
    }

    @Test fun ignoresUnknownAndNonJsonText() {
        assertNull(Messages.decodeInbound("pong"))
        assertNull(Messages.decodeInbound("""{"t":"mystery","id":"x"}"""))
        assertNull(Messages.decodeInbound("""{"t":"frame_req"}""")) // id is required
    }

    @Test fun encodesOutboundWithType() {
        val txt = Messages.encode(PhoneAck(id = "a", ok = true))
        assertEquals(Json.parseToJsonElement("""{"t":"ack","id":"a","ok":true}"""), Json.parseToJsonElement(txt))
        val err = Messages.encode(FrameError(id = "b", err = FrameErrorCode.not_broadcasting))
        assertEquals(Json.parseToJsonElement("""{"t":"frame_err","id":"b","err":"not_broadcasting"}"""), Json.parseToJsonElement(err))
    }
}
