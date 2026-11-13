package pb.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
            "TreeRequest.default.json" to TreeRequest.serializer(),
            "TreeResponse.android.json" to TreeResponse.serializer(),
            "WaitRequest.default.json" to WaitRequest.serializer(),
            "WaitResponse.hit.json" to WaitResponse.serializer(),
            "TreeError.no_tree.json" to TreeError.serializer(),
            "SaveImageRequest.default.json" to SaveImageRequest.serializer(),
            "SaveImageResponse.ok.json" to SaveImageResponse.serializer(),
            "SaveImageResponse.err.json" to SaveImageResponse.serializer(),
        )
        for ((name, ser) in cases) {
            @Suppress("UNCHECKED_CAST")
            val s = ser as kotlinx.serialization.KSerializer<Any>
            val decoded = Messages.json.decodeFromString(s, Fixtures.text(name))
            val reencoded = Json.parseToJsonElement(Messages.json.encodeToString(s, decoded))
            assertEquals(name, Fixtures.dropNulls(withZodDefaults(Fixtures.json(name))), Fixtures.dropNulls(reencoded))
        }
    }

    /**
     * What zod's parse yields for a fixture: fields added to the contract with a default (absent from older fixtures)
     * filled in. We always encode defaults, so the re-encoded message carries them.
     */
    private fun withZodDefaults(e: JsonElement): JsonElement {
        val o = e.jsonObject
        fun JsonObject.plus(defaults: Map<String, JsonElement>) = JsonObject(defaults + this)
        return when (o["t"]?.jsonPrimitive?.content) {
            "frame_req" -> o.plus(mapOf("quietMs" to JsonPrimitive(0), "maxSettleMs" to JsonPrimitive(1500)))
            "hello" -> JsonObject(o + ("caps" to o["caps"]!!.jsonObject.plus(mapOf("events" to JsonPrimitive(false), "saveImage" to JsonPrimitive(false)))))
            else -> o
        }
    }

    @Test fun decodesTreeWaitAndSaveRequests() {
        val tree = Messages.decodeInbound(Fixtures.text("TreeRequest.default.json")) as TreeRequest
        assertEquals(TreeRequest(id = "01JCF8Z5Q7H3K9M2N4P6R8T0VW", quietMs = 150, maxSettleMs = 1500), tree)
        val wait = Messages.decodeInbound(Fixtures.text("WaitRequest.default.json")) as WaitRequest
        assertEquals("Send", wait.text)
        assertEquals(false, wait.absent)
        assertEquals(10_000, wait.timeoutMs)
        val save = Messages.decodeInbound(Fixtures.text("SaveImageRequest.default.json"))
        assertEquals(SaveImageRequest(id = "01JCF8Z5Q7H3K9M2N4P6R8T0VW"), save)
    }

    @Test fun newRequestsApplyContractDefaults() {
        assertEquals(TreeRequest(id = "x", quietMs = 150, maxSettleMs = 1500), Messages.decodeInbound("""{"t":"tree_req","id":"x"}"""))
        assertEquals(
            WaitRequest(id = "x", quietMs = 150, maxSettleMs = 1500, text = "OK", absent = false, timeoutMs = 10_000),
            Messages.decodeInbound("""{"t":"wait_req","id":"x","text":"OK"}"""),
        )
        val frame = Messages.decodeInbound("""{"t":"frame_req","id":"x","quietMs":120}""") as FrameRequest
        assertEquals(120, frame.quietMs)
        assertEquals(1500, frame.maxSettleMs)
    }

    @Test fun capsDefaultFalseWhenAbsent() {
        val ios = Messages.json.decodeFromString(PhoneHello.serializer(), Fixtures.text("PhoneHello.ios.json"))
        assertFalse(ios.caps.events)
        assertFalse(ios.caps.saveImage)
        val android = Messages.json.decodeFromString(PhoneHello.serializer(), Fixtures.text("PhoneHello.android.json"))
        assertTrue(android.caps.events && android.caps.saveImage)
    }

    @Test fun rejectsOutOfRangeTreeAndWaitRequests() {
        for (bad in listOf(
            """{"t":"tree_req","id":"x","quietMs":1001}""",
            """{"t":"tree_req","id":"x","maxSettleMs":5001}""",
            """{"t":"wait_req","id":"x","text":""}""",
            """{"t":"wait_req","id":"x","text":"${"a".repeat(201)}"}""",
            """{"t":"wait_req","id":"x","text":"a","timeoutMs":60001}""",
            """{"t":"wait_req","id":"x"}""",
            """{"t":"frame_req","id":"x","quietMs":-1}""",
            """{"t":"frame_req","id":"x","maxSettleMs":6000}""",
        )) assertNull(bad, Messages.decodeInbound(bad))
    }

    @Test fun encodesTreeErrorAndSaveImage() {
        assertEquals(Fixtures.json("TreeError.no_tree.json"),
            Json.parseToJsonElement(Messages.encode(TreeError(id = "01JCF8Z5Q7H3K9M2N4P6R8T0VW", err = TreeErrorCode.no_tree))))
        assertEquals(Fixtures.json("SaveImageResponse.err.json"),
            Json.parseToJsonElement(Messages.encode(SaveImageResponse(id = "01JCF8Z5Q7H3K9M2N4P6R8T0VW", ok = false, err = SaveImageErrorCode.not_broadcasting))))
        assertEquals(Fixtures.json("SaveImageResponse.ok.json"),
            Json.parseToJsonElement(Messages.encode(SaveImageResponse(id = "01JCF8Z5Q7H3K9M2N4P6R8T0VW", ok = true, name = "Screenshot_20261114-221500_esp-auto.jpg"))))
    }

    @Test fun treeResponseIsFlatSnapshot() {
        val res = Messages.json.decodeFromString(TreeResponse.serializer(), Fixtures.text("TreeResponse.android.json"))
        val wait = Messages.json.decodeFromString(WaitResponse.serializer(), Fixtures.text("WaitResponse.hit.json"))
        assertEquals(wait.tree, res.snapshot)
        assertEquals(res, TreeResponse.of(res.id, res.snapshot))
        val bad = res.copy(a11y = res.a11y.map { it.copy(x = 1.5) })
        assertTrue(runCatching { Messages.encode(bad) }.isFailure)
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
        assertEquals(FrameRequest(id = "x", maxSide = 1024, quality = 0.7, ocr = true, a11y = true, settleMs = 300), req)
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
