package pb.core.setup

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import pb.core.Fixtures

class SetupMessagesTest {
    private fun encoded(cmd: SetupCommand) = Json.parseToJsonElement(SetupMessages.encode(cmd).toString(Charsets.UTF_8))

    @Test fun `commands encode exactly like the contract fixtures`() {
        assertEquals(Fixtures.json("SetupCommand.scan_wifi.json"), encoded(SetupCommand.ScanWifi))
        assertEquals(Fixtures.json("SetupCommand.set_wifi.json"), encoded(SetupCommand.SetWifi("HomeNet", "correct horse battery")))
        assertEquals(Fixtures.json("SetupCommand.set_server.json"), encoded(SetupCommand.SetServer(
            "https://phonepilot.example.com", "rig_01J9Z3F2K8Q4W6E8R0T2Y4U6I8", "bt_9f8e7d6c5b4a39281706f5e4d3c2b1a0ffeeddccbbaa")))
        assertEquals(Json.parseToJsonElement("""{"op":"reboot"}"""), encoded(SetupCommand.Reboot))
        assertEquals(Json.parseToJsonElement("""{"op":"forget"}"""), encoded(SetupCommand.Forget))
        assertEquals(Fixtures.json("SetupCommand.claim.json"), encoded(SetupCommand.Claim("ph_01")))
    }

    @Test fun `command fixtures decode back to the same commands`() {
        val dec = { name: String -> SetupMessages.json.decodeFromString(SetupCommand.serializer(), Fixtures.text(name)) }
        assertEquals(SetupCommand.ScanWifi, dec("SetupCommand.scan_wifi.json"))
        assertEquals(SetupCommand.SetWifi("HomeNet", "correct horse battery"), dec("SetupCommand.set_wifi.json"))
        assertEquals("rig_01J9Z3F2K8Q4W6E8R0T2Y4U6I8", (dec("SetupCommand.set_server.json") as SetupCommand.SetServer).rigId)
        assertEquals(SetupCommand.Claim("ph_01"), dec("SetupCommand.claim.json"))
    }

    @Test fun `a claimed status carries the phone id`() {
        val s = SetupMessages.status(Fixtures.text("SetupStatus.claimed.json").toByteArray())
        assertEquals("ph_01", s.phoneId); assertEquals("rig_01", s.rigId); assertEquals("0.3.0", s.fw)
        assertEquals(Fixtures.json("SetupStatus.claimed.json"), Json.parseToJsonElement(SetupMessages.json.encodeToString(SetupStatus.serializer(), s)))
    }

    @Test fun `phones-first app shapes match the fixtures`() {
        val j = SetupMessages.json
        for (name in listOf("SetupProgressRequest.default.json", "SetupProgressRequest.failed.json")) {
            val r = j.decodeFromString(SetupProgressRequest.serializer(), Fixtures.text(name))
            assertEquals(Fixtures.json(name), Json.parseToJsonElement(j.encodeToString(SetupProgressRequest.serializer(), r)))
        }
        assertEquals(SetupProgressRequest(SetupStep.CLICKER_WIFI, StepState.ACTIVE),
            j.decodeFromString(SetupProgressRequest.serializer(), Fixtures.text("SetupProgressRequest.default.json")))
        val attach = j.decodeFromString(AttachClickerRequest.serializer(), Fixtures.text("AttachClickerRequest.default.json"))
        assertEquals(Fixtures.json("AttachClickerRequest.default.json"), Json.parseToJsonElement(j.encodeToString(AttachClickerRequest.serializer(), attach)))
        val n = j.decodeFromString(AppNewClickerResponse.serializer(), Fixtures.text("AppNewClickerResponse.default.json"))
        assertEquals("rig_02", n.clickerId); assertEquals("https://esp-auto.mathew.workers.dev", n.origin)
        assertFalse(n.toString().contains(n.bridgeToken))
        val st = j.decodeFromString(RigStatus.serializer(), Fixtures.text("RigStatus.phones_first.json"))
        assertEquals("ph_01", st.you); assertEquals("Clicker F429", st.clicker!!.name); assertTrue(st.clicker!!.features.selectPhone)
        assertEquals("pending", st.phones!![1].attach); assertEquals(true, st.phones!![0].clickerConnected)
        assertEquals(StepState.DONE, st.phones!![0].setup!!["linked"]!!.state)
        assertFalse(st.phoneOnly)
        assertTrue(j.decodeFromString(RigStatus.serializer(), Fixtures.text("RigStatus.phone_only.json")).let { it.phoneOnly && it.clicker == null })
        val act = j.decodeFromString(AppActivity.serializer(), Fixtures.text("AppActivity.working.json"))
        assertEquals(4, act.run!!.step); assertEquals("running", act.run!!.status)
        assertNull(j.decodeFromString(AppActivity.serializer(), Fixtures.text("AppActivity.idle.json")).run)
    }

    @Test fun `the contract's invalid commands are refused before anything is sent`() {
        for (name in listOf("SetupCommand.claim_empty.json", "SetupCommand.empty_ssid.json", "SetupCommand.http_origin.json")) {
            val cmd = SetupMessages.json.decodeFromString(SetupCommand.serializer(), Fixtures.text("invalid/$name"))
            assertThrows(name, SetupValidationException::class.java) { SetupMessages.encode(cmd) }
        }
    }

    @Test fun `setup detail is trimmed to the contract's 200 characters`() {
        assertEquals(200, SetupProgressRequest.of(SetupStep.READY, StepState.DONE, "x".repeat(300)).detail!!.length)
        assertNull(SetupProgressRequest.of(SetupStep.READY, StepState.DONE, "   ").detail)
    }

    @Test fun `firmware versions compare like the contract`() {
        assertTrue(Firmware.hasClickerFeatures("0.3.0")); assertTrue(Firmware.hasClickerFeatures("0.3.1"))
        assertTrue(Firmware.hasClickerFeatures("1.0")); assertTrue(Firmware.hasClickerFeatures("0.3.0-dev+5"))
        assertFalse(Firmware.hasClickerFeatures("0.2.9")); assertFalse(Firmware.hasClickerFeatures("0.2.0-sim"))
        assertFalse(Firmware.hasClickerFeatures(null)); assertFalse(Firmware.hasClickerFeatures(""))
    }

    @Test fun `Wi-Fi preselects the phone's own network, else the strongest`() {
        val list = listOf(WifiNetwork("Cafe", -40, true), WifiNetwork("Home", -70, true), WifiNetwork("Home", -60, true))
        assertEquals(WifiNetwork("Home", -60, true), WifiList.preselect(list, "\"Home\""))
        assertEquals("Cafe", WifiList.preselect(list, "<unknown ssid>")?.ssid)   // Android hid it (no location permission)
        assertEquals("Cafe", WifiList.preselect(list, "Elsewhere")?.ssid)       // the Clicker can't see the phone's network
        assertNull(WifiList.preselect(emptyList(), "Home"))
        assertNull(WifiList.phoneSsid("\"\""))
        assertEquals("My \"Net\"", WifiList.phoneSsid("\"My \"Net\"\""))
    }

    @Test fun `tap check accounts for the screen's aspect ratio and knows the Clicker's touches`() {
        val t = TapCheck.Target(0.5, 0.5, 0.1)          // radius = 10% of the width
        val aspect = 1440.0 / 3200.0
        assertTrue(TapCheck.hit(t, 0.5, 0.5, aspect))
        assertTrue(TapCheck.hit(t, 0.59, 0.5, aspect))
        assertTrue(TapCheck.hit(t, 0.5, 0.5 + 0.1 * aspect, aspect)) // 10% of the width, expressed in height units
        assertFalse(TapCheck.hit(t, 0.5, 0.6, aspect))                 // 10% of the height is ~22% of the width
        assertFalse(TapCheck.hit(t, 0.75, 0.5, aspect))
        assertTrue(TapCheck.fromClicker("Clicker-F429-T")); assertTrue(TapCheck.fromClicker("PhoneBridge-F429-T"))
        assertTrue(TapCheck.fromClicker("Phonepilot Keyboard F429-T")); assertTrue(TapCheck.fromClicker("Phonepilot Keyboard"))
        assertTrue(TapCheck.fromClicker("Phonepilot")); assertTrue(TapCheck.fromClicker("Tappet Keyboard F429-T"))
        assertFalse(TapCheck.fromClicker("Magic Keyboard"))
        assertFalse(TapCheck.fromClicker("sec_touchscreen")); assertFalse(TapCheck.fromClicker(null))
    }

    @Test fun `status fixtures decode`() {
        val on = SetupMessages.status(Fixtures.text("SetupStatus.online.json").toByteArray())
        assertEquals(WifiState.CONNECTED, on.wifi); assertEquals(ServerState.ONLINE, on.server)
        assertEquals("HomeNet", on.ssid); assertEquals(-52, on.rssi); assertEquals("touch", on.mode); assertTrue(on.bleConnected)
        val failed = SetupMessages.status(Fixtures.text("SetupStatus.wifi_failed.json").toByteArray())
        assertEquals(WifiState.FAILED, failed.wifi); assertEquals("wrong_password", failed.err); assertNull(failed.ssid)
        assertEquals(ServerState.UNSET, failed.server)
        // Round trip: encoding the decoded status gives the fixture back.
        assertEquals(Fixtures.json("SetupStatus.online.json"), Json.parseToJsonElement(SetupMessages.json.encodeToString(SetupStatus.serializer(), on)))
    }

    @Test fun `network list fixture decodes and tidies`() {
        val list = SetupMessages.networks(Fixtures.text("WifiNetworkList.default.json").toByteArray()).networks
        assertEquals(listOf("HomeNet", "HomeNet-5G", "Cafe Guest"), list.map { it.ssid })
        assertFalse(list.last().secure)
        val messy = list + WifiNetwork("HomeNet", -90, true) + WifiNetwork(" ", -30, false) + WifiNetwork("Near", -40, true)
        assertEquals(listOf("Near", "HomeNet", "HomeNet-5G", "Cafe Guest"), WifiList.tidy(messy).map { it.ssid })
        assertEquals(listOf(4, 3, 2, 1, 0), listOf(-48, -61, -70, -80, -95).map(WifiList::bars))
    }

    @Test fun `app API fixtures decode`() {
        val rig = SetupMessages.json.decodeFromString(RigStatus.serializer(), Fixtures.text("RigStatus.online.json"))
        assertTrue(rig.bridge.online); assertTrue(rig.phone.online); assertEquals(1440.0, rig.phone.screen!!.w, 0.0)
        val off = SetupMessages.json.decodeFromString(RigStatus.serializer(), Fixtures.text("RigStatus.offline.json"))
        assertFalse(off.bridge.online)
        val ack = SetupMessages.json.decodeFromString(DeviceAck.serializer(), Fixtures.text("DeviceAck.error.json"))
        assertFalse(ack.ok); assertEquals("ble_disconnected", ack.err)
        assertTrue(SetupMessages.json.decodeFromString(DeviceAck.serializer(), Fixtures.text("DeviceAck.ok.json")).ok)
        assertEquals("""{"x":0.5,"y":0.25}""", SetupMessages.json.encodeToString(AppTestTapRequest.serializer(), AppTestTapRequest(0.5, 0.25)))
    }

    @Test fun `limits are enforced before anything is sent`() {
        assertThrows(SetupValidationException::class.java) { SetupMessages.encode(SetupCommand.SetWifi("", "")) }
        assertThrows(SetupValidationException::class.java) { SetupMessages.encode(SetupCommand.SetWifi("x".repeat(33), "")) }
        assertThrows(SetupValidationException::class.java) { SetupMessages.encode(SetupCommand.SetWifi("Net", "short")) }
        assertThrows(SetupValidationException::class.java) { SetupMessages.encode(SetupCommand.SetWifi("Net", "p".repeat(64))) }
        assertThrows(SetupValidationException::class.java) { SetupMessages.encode(SetupCommand.SetServer("http://x.dev", "r", "t")) }
        assertThrows(SetupValidationException::class.java) { SetupMessages.encode(SetupCommand.SetServer("https://x.dev", "r", "t".repeat(129))) }
        SetupMessages.encode(SetupCommand.SetWifi("Open cafe", "")) // open network: empty password is fine
    }

    @Test fun `passwords with symbols are accepted and survive JSON`() {
        val pw = "p@\$\$w0rd#1 \"q\" \\ é"
        assertTrue(WifiList.canJoin("HomeNetwork", pw, secure = true, other = false))
        val back = SetupMessages.json.decodeFromString(SetupCommand.serializer(), SetupMessages.encode(SetupCommand.SetWifi("HomeNetwork", pw)).toString(Charsets.UTF_8))
        assertEquals(SetupCommand.SetWifi("HomeNetwork", pw), back)
    }

    @Test fun `join rules`() {
        assertFalse(WifiList.canJoin("Net", "", secure = true, other = false))
        assertFalse(WifiList.canJoin("Net", "1234567", secure = true, other = false))
        assertTrue(WifiList.canJoin("Net", "12345678", secure = true, other = false))
        assertTrue(WifiList.canJoin("Cafe", "", secure = false, other = false))
        assertTrue(WifiList.canJoin("Typed", "", secure = true, other = true))     // open network typed by hand
        assertFalse(WifiList.canJoin("Typed", "short", secure = true, other = true))
        assertFalse(WifiList.canJoin("  ", "12345678", secure = true, other = true))
        assertFalse(WifiList.canJoin("x".repeat(33), "12345678", secure = true, other = true))
        assertFalse(WifiList.canJoin("Net", "p".repeat(64), secure = true, other = false))
    }

    @Test fun `secrets never appear in toString`() {
        assertFalse(SetupCommand.SetWifi("Net", "hunter2hunter2").toString().contains("hunter2"))
        assertFalse(SetupCommand.SetServer("https://x.dev", "r", "bt_secret").toString().contains("bt_secret"))
        assertFalse(AppBridgeTokenResponse("bt_secret").toString().contains("bt_secret"))
        assertFalse(AttachFlow.WifiAnswer.Join("Net", "hunter2hunter2").toString().contains("hunter2"))
    }

    @Test fun `firmware error codes read as words`() {
        assertEquals("Wrong Wi-Fi password. Check it and try again.", WifiList.explain("wrong_password"))
        assertEquals("The Phonepilot Keyboard couldn't join: some new thing. Try again.", WifiList.explain("some_new_thing"))
        assertTrue(WifiList.explain("timeout").contains("2.4 GHz"))
        assertTrue(WifiList.explain("wifi_204").contains("Wi-Fi error 204"))
        // No banned words in anything a person reads.
        for (e in listOf(null, "wrong_password", "no_ap", "timeout", "assoc_failed", "auth_failed", "auth", "dns", "tls", "wifi_2", "x_y")) {
            assertFalse(e.toString(), Regex("(?i)\\b(board|rig|bridge|token|hub|device)\\b").containsMatchIn(WifiList.explain(e)))
        }
    }
}
