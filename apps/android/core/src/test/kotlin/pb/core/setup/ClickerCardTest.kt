package pb.core.setup

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import pb.core.Fixtures

class ClickerCardTest {
    private fun fixture(name: String) = SetupMessages.json.decodeFromString(RigStatus.serializer(), Fixtures.text(name))

    /** A Clicker hub with this Android phone (ph_a) and one other phone. */
    private fun hub(
        active: String = "ph_a",
        otherPlatform: String = "ios",
        fw: String = "0.3.0",
        online: Boolean = true,
        ble: Boolean = true,
        mode: String = "touch",
        attach: String? = "attached",
        connected: Boolean? = null,
    ) = RigStatus(
        rigId = "rig_01", paused = false, bridge = RigStatus.Bridge(online, fw, mode, ble), phone = RigStatus.Phone(true),
        phones = listOf(
            RigStatus.RigPhone("ph_a", "iQOO", "android", true, active == "ph_a", attach = attach, clickerConnected = connected),
            RigStatus.RigPhone("ph_b", "Office phone", otherPlatform, true, active == "ph_b"),
        ),
        clicker = RigStatus.Clicker("rig_01", "Clicker F429", fw, RigStatus.Features(Firmware.hasClickerFeatures(fw), Firmware.hasClickerFeatures(fw), Firmware.hasClickerFeatures(fw))),
        you = "ph_a",
    )

    @Test fun `nothing loaded yet`() = assertEquals(ClickerCard.Loading, ClickerCard.of(null))

    @Test fun `a phone with no Clicker offers Attach Clicker`() {
        assertEquals(ClickerCard.None, ClickerCard.of(fixture("RigStatus.phone_only.json")))
        assertFalse(ClickerCard.connectedHere(fixture("RigStatus.phone_only.json")))
    }

    @Test fun `attached and connected, from the contract fixture`() {
        assertEquals(ClickerCard.Connected("Clicker F429"), ClickerCard.of(fixture("RigStatus.phones_first.json")))
    }

    @Test fun `attach started on the computer asks to finish here`() {
        assertEquals(ClickerCard.Finish("Clicker F429"), ClickerCard.of(hub(attach = "pending")))
        // The iPhone in the fixture is pending: from its side the card says Finish too.
        val asIphone = fixture("RigStatus.phones_first.json").copy(you = "ph_02")
        assertEquals(ClickerCard.Finish("Clicker F429"), ClickerCard.of(asIphone, "ios"))
    }

    @Test fun `serving another phone offers Use it here`() {
        assertEquals(ClickerCard.Elsewhere("Clicker F429", "Office phone", null), ClickerCard.of(hub(active = "ph_b")))
    }

    @Test fun `old firmware with two phones of the same kind says to update, only then`() {
        val card = ClickerCard.of(hub(active = "ph_b", otherPlatform = "android", fw = "0.2.0")) as ClickerCard.Elsewhere
        assertEquals("Update the Phonepilot Keyboard to 0.3.0 to switch between two Android phones", card.update)
        assertNull((ClickerCard.of(hub(active = "ph_b", otherPlatform = "ios", fw = "0.2.0")) as ClickerCard.Elsewhere).update)
        assertNull((ClickerCard.of(hub(active = "ph_b", otherPlatform = "android", fw = "0.3.0")) as ClickerCard.Elsewhere).update)
        assertNull(ClickerCard.updateNote(hub(fw = "0.2.0")))
        assertEquals("Update the Phonepilot Keyboard to 0.3.0 to switch between two Android phones", ClickerCard.updateNote(hub(otherPlatform = "android", fw = "0.2.0")))
    }

    @Test fun `offline and not connected`() {
        assertEquals(ClickerCard.Offline("Clicker F429"), ClickerCard.of(hub(online = false, connected = false)))
        assertEquals(ClickerCard.NotConnected("Clicker F429"), ClickerCard.of(hub(ble = false, connected = false)))
    }

    @Test fun `without clickerConnected the hub's bridge fields decide`() {
        assertTrue(ClickerCard.connectedHere(hub()))
        assertFalse(ClickerCard.connectedHere(hub(mode = "abs_mouse")))   // serving an iPhone's mode
        assertFalse(ClickerCard.connectedHere(hub(ble = false)))
        assertFalse(ClickerCard.connectedHere(hub(active = "ph_b")))
        // clickerConnected wins when present.
        assertFalse(ClickerCard.connectedHere(hub(connected = false)))
        assertTrue(ClickerCard.connectedHere(hub(ble = false, connected = true)))
    }

    @Test fun `a nameless Clicker is just the Clicker, a nameless phone is described`() {
        val r = hub(active = "ph_b").let { it.copy(clicker = it.clicker!!.copy(name = ""), phones = it.phones!!.map { p -> if (p.id == "ph_b") p.copy(name = "") else p }) }
        assertEquals(ClickerCard.Elsewhere("Phonepilot Keyboard", "the iPhone", null), ClickerCard.of(r))
    }

    @Test fun `use-it-here errors read plainly`() {
        assertEquals("A task is using this Phonepilot Keyboard. Stop it or wait for it to finish.", ClickerCard.explainUseError("busy", "a task is running"))
        assertEquals("Update the Clicker to 0.3.0 to switch between two iPhones", ClickerCard.explainUseError("conflict", "Update the Clicker to 0.3.0 to switch between two iPhones"))
        assertEquals("The Phonepilot Keyboard couldn't switch to this phone. Try again.", ClickerCard.explainUseError("http_500", null))
    }
}
