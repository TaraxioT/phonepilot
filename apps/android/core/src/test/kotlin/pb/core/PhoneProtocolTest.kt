package pb.core

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PhoneProtocolTest {
    private fun t(s: String?) = s?.let { Json.parseToJsonElement(it).jsonObject["t"]!!.jsonPrimitive.content }

    private class Fake(var frame: FrameResult, var clipOk: Boolean = true) : PhoneProtocol.Port {
        val requests = mutableListOf<FrameRequest>()
        val clips = mutableListOf<String>()
        override suspend fun frame(req: FrameRequest): FrameResult { requests += req; return frame }
        override suspend fun setClipboard(text: String): Boolean { clips += text; return clipOk }
    }

    private val ok = FrameResult.Ok(FrameResponse(id = "", ts = 1, w = 461, h = 1024, jpegB64 = "AA==", ocr = emptyList()))

    @Test fun answersFrameRequestWithItsId() = runTest {
        val port = Fake(ok)
        val reply = PhoneProtocol(port).handle(Fixtures.text("FrameRequest.default.json"))
        val obj = Json.parseToJsonElement(reply!!).jsonObject
        assertEquals("frame", obj["t"]!!.jsonPrimitive.content)
        assertEquals("01JCF8Z5Q7H3K9M2N4P6R8T0VW", obj["id"]!!.jsonPrimitive.content)
        assertEquals(300, port.requests.single().settleMs)
    }

    @Test fun mapsFailuresToFrameErr() = runTest {
        val port = Fake(FrameResult.Err(FrameErrorCode.not_broadcasting))
        val reply = PhoneProtocol(port).handle(Fixtures.text("FrameRequest.default.json"))
        assertEquals("""{"t":"frame_err","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","err":"not_broadcasting"}""", reply)
    }

    @Test fun portExceptionBecomesInternal() = runTest {
        val port = object : PhoneProtocol.Port {
            override suspend fun frame(req: FrameRequest): FrameResult = error("boom")
            override suspend fun setClipboard(text: String) = true
        }
        val reply = PhoneProtocol(port).handle(Fixtures.text("FrameRequest.default.json"))
        assertEquals("frame_err", t(reply))
        assertEquals("internal", Json.parseToJsonElement(reply!!).jsonObject["err"]!!.jsonPrimitive.content)
    }

    @Test fun clipboardSetIsAcked() = runTest {
        val port = Fake(ok)
        val reply = PhoneProtocol(port).handle(Fixtures.text("ClipboardSet.default.json"))
        assertEquals(listOf("Grüße 👋"), port.clips)
        assertEquals("""{"t":"ack","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","ok":true}""", reply)
        port.clipOk = false
        assertEquals("""{"t":"ack","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","ok":false}""", PhoneProtocol(port).handle(Fixtures.text("ClipboardSet.default.json")))
    }

    @Test fun ignoresPongAndUnknown() = runTest {
        val p = PhoneProtocol(Fake(ok))
        assertNull(p.handle("pong"))
        assertNull(p.handle("""{"t":"cmd","id":"x"}"""))
    }
}
