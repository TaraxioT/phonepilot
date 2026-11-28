package pb.core

import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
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

    @Test fun cutsTheFramesForegroundAppToTheContractLimit() = runTest {
        val long = "com.example." + "x".repeat(300)
        val reply = PhoneProtocol(Fake(FrameResult.Ok(ok.response.copy(fg = long)))).handle(Fixtures.text("FrameRequest.default.json"))
        val obj = Json.parseToJsonElement(reply!!).jsonObject
        assertEquals("frame", obj["t"]!!.jsonPrimitive.content)
        assertEquals(long.take(Messages.FG_MAX), obj["fg"]!!.jsonPrimitive.content)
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

    private class TreePort(val src: TreeSource?, var save: SaveImageResult = SaveImageResult.Ok("Screenshot_x_phonepilot.jpg")) : PhoneProtocol.Port {
        var frames = 0
        override suspend fun frame(req: FrameRequest): FrameResult { frames++; return FrameResult.Ok(FrameResponse(id = "", ts = 1, w = 1, h = 1, jpegB64 = "", ocr = emptyList())) }
        override suspend fun setClipboard(text: String) = true
        override fun tree() = src
        override suspend fun saveImage() = save
    }

    private fun obj(s: String?) = Json.parseToJsonElement(s!!).jsonObject

    @Test fun treeRequestWithoutServiceIsNoTree() = runTest {
        val p = PhoneProtocol(TreePort(null))
        assertEquals("""{"t":"tree_err","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","err":"no_tree"}""", p.handle(Fixtures.text("TreeRequest.default.json")))
        assertEquals("""{"t":"tree_err","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","err":"no_tree"}""", p.handle(Fixtures.text("WaitRequest.default.json")))
    }

    @Test fun treeRequestSettlesThenReadsTheTree() = runTest {
        val tree = FakeTree(UiActivity { testScheduler.currentTime }, listOf("Send"))
        val p = PhoneProtocol(TreePort(tree), now = { testScheduler.currentTime }, wallClock = { 1794600000000 })
        val reply = obj(p.handle(Fixtures.text("TreeRequest.default.json")))
        assertEquals("tree", reply["t"]!!.jsonPrimitive.content)
        assertEquals(1080, reply["w"]!!.jsonPrimitive.content.toInt())
        assertEquals(2400, reply["h"]!!.jsonPrimitive.content.toInt())
        assertEquals("com.example", reply["fg"]!!.jsonPrimitive.content)
        assertEquals("true", reply["settled"]!!.jsonPrimitive.content)
        assertEquals(150, testScheduler.currentTime) // quietMs, no fixed settle
        assertEquals(1, tree.reads)
        assertEquals(null, reply["jpegB64"])
    }

    @Test fun treeReadFailureIsInternal() = runTest {
        val tree = FakeTree(UiActivity { testScheduler.currentTime }).also { it.fail = true }
        val reply = PhoneProtocol(TreePort(tree), now = { testScheduler.currentTime }).handle(Fixtures.text("TreeRequest.default.json"))
        assertEquals("internal", obj(reply)["err"]!!.jsonPrimitive.content)
    }

    @Test fun waitHitSettlesAndAnswersWithTheTree() = runTest {
        val tree = FakeTree(UiActivity { testScheduler.currentTime }, listOf("Typing…"))
        val p = PhoneProtocol(TreePort(tree), now = { testScheduler.currentTime })
        launch { delay(1_000); tree.show("Send") }
        val reply = obj(p.handle(Fixtures.text("WaitRequest.default.json")))
        assertEquals("wait", reply["t"]!!.jsonPrimitive.content)
        assertEquals("true", reply["hit"]!!.jsonPrimitive.content)
        assertEquals("Send", reply["tree"]!!.jsonObject["a11y"]!!.jsonArray[0].jsonObject["text"]!!.jsonPrimitive.content)
        assertEquals(1_150, testScheduler.currentTime) // hit at 1 s, then 150 ms quiet
    }

    @Test fun waitTimeoutAnswersMiss() = runTest {
        val tree = FakeTree(UiActivity { testScheduler.currentTime }, listOf("A"))
        val p = PhoneProtocol(TreePort(tree), now = { testScheduler.currentTime })
        val reply = obj(p.handle("""{"t":"wait_req","id":"w","text":"Z","timeoutMs":2000}"""))
        assertEquals("false", reply["hit"]!!.jsonPrimitive.content)
        assertEquals("A", reply["tree"]!!.jsonObject["a11y"]!!.jsonArray[0].jsonObject["text"]!!.jsonPrimitive.content)
        assertEquals(2_000, testScheduler.currentTime)
    }

    @Test fun longWaitDoesNotBlockFramesOrTrees() = runTest {
        val tree = FakeTree(UiActivity { testScheduler.currentTime }, listOf("A"))
        val port = TreePort(tree)
        val p = PhoneProtocol(port, now = { testScheduler.currentTime })
        val wait = async { p.handle("""{"t":"wait_req","id":"w","text":"Z","timeoutMs":60000}""") }
        advanceTimeBy(100)
        assertEquals("frame", t(p.handle(Fixtures.text("FrameRequest.default.json"))))
        assertEquals("tree", t(p.handle(Fixtures.text("TreeRequest.default.json"))))
        assertEquals("ack", t(p.handle(Fixtures.text("ClipboardSet.default.json"))))
        assertEquals(1, port.frames)
        assertTrue(wait.isActive)
        wait.cancel()
    }

    @Test fun saveImageRepliesOkOrErr() = runTest {
        val port = TreePort(null, SaveImageResult.Ok("Screenshot_20261114-221500_phonepilot.jpg"))
        val p = PhoneProtocol(port)
        assertEquals(Fixtures.json("SaveImageResponse.ok.json"), Json.parseToJsonElement(p.handle(Fixtures.text("SaveImageRequest.default.json"))!!))
        port.save = SaveImageResult.Err(SaveImageErrorCode.not_broadcasting)
        assertEquals(Fixtures.json("SaveImageResponse.err.json"), Json.parseToJsonElement(p.handle(Fixtures.text("SaveImageRequest.default.json"))!!))
        val boom = object : PhoneProtocol.Port {
            override suspend fun frame(req: FrameRequest): FrameResult = error("x")
            override suspend fun setClipboard(text: String) = true
            override suspend fun saveImage(): SaveImageResult = error("disk full")
        }
        assertEquals("internal", obj(PhoneProtocol(boom).handle(Fixtures.text("SaveImageRequest.default.json")))["err"]!!.jsonPrimitive.content)
    }

    @Test fun screenshotNameLooksLikeASystemScreenshot() {
        assertEquals("Screenshot_20261114-221500_phonepilot.jpg",
            ScreenshotName.of(java.time.ZonedDateTime.of(2026, 11, 14, 22, 15, 0, 0, java.time.ZoneOffset.UTC).toInstant().toEpochMilli(), java.time.ZoneOffset.UTC))
    }

    private class LaunchPort(val apps: List<LaunchApp>, var startOk: Boolean = true) : PhoneProtocol.Port {
        val started = mutableListOf<String>()
        override suspend fun frame(req: FrameRequest): FrameResult = error("unused")
        override suspend fun setClipboard(text: String) = true
        override suspend fun launcherApps() = apps
        override suspend fun startApp(pkg: String): Boolean { started += pkg; return startOk }
    }

    private val apps = listOf(LaunchApp("WhatsApp", "com.whatsapp"), LaunchApp("WhatsApp Business", "com.whatsapp.w4b"), LaunchApp("Clock", "com.android.deskclock"))

    @Test fun launchOpensTheMatchedApp() = runTest {
        val port = LaunchPort(apps)
        assertEquals(Fixtures.json("LaunchResponse.ok.json"), Json.parseToJsonElement(PhoneProtocol(port).handle(Fixtures.text("LaunchRequest.default.json"))!!))
        assertEquals(listOf("com.whatsapp"), port.started)
    }

    @Test fun launchAmbiguousAndNotFoundStartNothing() = runTest {
        val port = LaunchPort(apps)
        val p = PhoneProtocol(port)
        assertEquals(Fixtures.json("LaunchResponse.ambiguous.json"),
            Json.parseToJsonElement(p.handle("""{"t":"launch_req","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","name":"whats"}""")!!))
        assertEquals("not_found", obj(p.handle("""{"t":"launch_req","id":"x","name":"Telegram"}"""))["err"]!!.jsonPrimitive.content)
        assertTrue(port.started.isEmpty())
    }

    @Test fun launchStartFailureIsInternal() = runTest {
        val port = LaunchPort(apps, startOk = false)
        assertEquals("internal", obj(PhoneProtocol(port).handle(Fixtures.text("LaunchRequest.default.json")))["err"]!!.jsonPrimitive.content)
        val boom = object : PhoneProtocol.Port {
            override suspend fun frame(req: FrameRequest): FrameResult = error("x")
            override suspend fun setClipboard(text: String) = true
            override suspend fun launcherApps(): List<LaunchApp> = error("pm died")
        }
        assertEquals("internal", obj(PhoneProtocol(boom).handle(Fixtures.text("LaunchRequest.default.json")))["err"]!!.jsonPrimitive.content)
    }

    @Test fun launchRunsAlongsideALongWait() = runTest {
        val tree = FakeTree(UiActivity { testScheduler.currentTime }, listOf("A"))
        val port = object : PhoneProtocol.Port {
            override suspend fun frame(req: FrameRequest): FrameResult = error("x")
            override suspend fun setClipboard(text: String) = true
            override fun tree() = tree
            override suspend fun launcherApps() = apps
            override suspend fun startApp(pkg: String) = true
        }
        val p = PhoneProtocol(port, now = { testScheduler.currentTime })
        val wait = async { p.handle("""{"t":"wait_req","id":"w","text":"Z","timeoutMs":60000}""") }
        advanceTimeBy(100)
        assertEquals("launch", t(p.handle(Fixtures.text("LaunchRequest.default.json"))))
        assertTrue(wait.isActive)
        wait.cancel()
    }

    @Test fun ignoresPongAndUnknown() = runTest {
        val p = PhoneProtocol(Fake(ok))
        assertNull(p.handle("pong"))
        assertNull(p.handle("""{"t":"cmd","id":"x"}"""))
    }
}
