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
            "https://esp-auto.example.workers.dev", "rig_01J9Z3F2K8Q4W6E8R0T2Y4U6I8", "bt_9f8e7d6c5b4a39281706f5e4d3c2b1a0ffeeddccbbaa")))
        assertEquals(Json.parseToJsonElement("""{"op":"reboot"}"""), encoded(SetupCommand.Reboot))
        assertEquals(Json.parseToJsonElement("""{"op":"forget"}"""), encoded(SetupCommand.Forget))
    }

    @Test fun `command fixtures decode back to the same commands`() {
        val dec = { name: String -> SetupMessages.json.decodeFromString(SetupCommand.serializer(), Fixtures.text(name)) }
        assertEquals(SetupCommand.ScanWifi, dec("SetupCommand.scan_wifi.json"))
        assertEquals(SetupCommand.SetWifi("HomeNet", "correct horse battery"), dec("SetupCommand.set_wifi.json"))
        assertEquals("rig_01J9Z3F2K8Q4W6E8R0T2Y4U6I8", (dec("SetupCommand.set_server.json") as SetupCommand.SetServer).rigId)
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
    }

    @Test fun `firmware error codes read as words`() {
        assertEquals("Wrong password", WifiList.explain("wrong_password"))
        assertEquals("Some new thing", WifiList.explain("some_new_thing"))
        assertTrue(WifiList.explain("timeout").contains("2.4 GHz"))
        assertTrue(WifiList.explain("wifi_204").startsWith("Wi-Fi error 204"))
    }
}
