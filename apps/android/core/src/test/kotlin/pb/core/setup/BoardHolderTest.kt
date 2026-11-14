package pb.core.setup

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import pb.core.Fixtures

class BoardHolderTest {
    private fun rig(json: String) = SetupMessages.json.decodeFromString(RigStatus.serializer(), json)

    private fun shared(active: String, mode: String = "touch", online: Boolean = true, ble: Boolean = true, you: String? = "ph_android"): RigStatus {
        val youField = if (you != null) ",\"you\":\"$you\"" else ""
        return rig("""
        {"rigId":"rig_01","paused":false,"activeRunId":null,
         "bridge":{"online":$online,"fw":"0.3.0","mode":"$mode","bleConnected":$ble,"lastSeen":1762880000000},
         "phone":{"online":true,"platform":"ios","lastSeen":1762880000000},
         "phones":[
           {"id":"ph_android","name":"iQOO","platform":"android","online":true,"active":${active == "ph_android"},"lastSeen":1762880000000},
           {"id":"ph_ios","name":"Office iPhone","platform":"ios","online":true,"active":${active == "ph_ios"},"lastSeen":null}
         ]$youField}
    """.trimIndent())
    }

    @Test fun `contract fixtures without phones or you still decode, and the holder is unknown`() {
        for (name in listOf("RigStatus.online.json", "RigStatus.offline.json")) {
            val r = SetupMessages.json.decodeFromString(RigStatus.serializer(), Fixtures.text(name))
            assertNull(r.phones); assertNull(r.you)
            assertEquals(BoardHolder.Unknown, BoardHolder.of(r))
            assertFalse(BoardHolder.connectedHere(r))
        }
    }

    @Test fun `phones and you decode`() {
        val r = shared(active = "ph_ios")
        assertEquals(listOf("ph_android", "ph_ios"), r.phones!!.map { it.id })
        assertEquals("ph_android", r.you)
        assertTrue(r.phones!![1].active); assertNull(r.phones!![1].lastSeen)
        assertEquals("iQOO", BoardHolder.me(r)!!.name)
    }

    @Test fun `another phone holding the board is named`() {
        assertEquals(BoardHolder.Other("Office iPhone", "ios"), BoardHolder.of(shared(active = "ph_ios", mode = "abs_mouse")))
        assertFalse(BoardHolder.connectedHere(shared(active = "ph_ios", mode = "abs_mouse")))
    }

    @Test fun `connected here needs this phone active, the board online over Bluetooth, and touch mode`() {
        assertEquals(BoardHolder.ThisPhone, BoardHolder.of(shared(active = "ph_android")))
        assertTrue(BoardHolder.connectedHere(shared(active = "ph_android")))
        // Just switched: active already, but the board is still restarting or reconnecting in the old mode.
        assertFalse(BoardHolder.connectedHere(shared(active = "ph_android", mode = "abs_mouse")))
        assertFalse(BoardHolder.connectedHere(shared(active = "ph_android", online = false)))
        assertFalse(BoardHolder.connectedHere(shared(active = "ph_android", ble = false)))
        assertTrue(BoardHolder.connectedHere(shared(active = "ph_android", mode = "abs_mouse"), platform = "ios"))
    }

    @Test fun `no you means unknown, not another phone`() {
        assertEquals(BoardHolder.Unknown, BoardHolder.of(shared(active = "ph_ios", you = null)))
    }

    @Test fun `partial and unknown fields are tolerated`() {
        val r = rig("""{"rigId":"r","paused":false,"bridge":{"online":false,"bleConnected":false},"phone":{"online":false},
            "phones":[{"id":"a","active":true,"future":1},{"id":"b"}],"you":"b","extra":{"x":1}}""")
        assertEquals(BoardHolder.Other("another phone", null), BoardHolder.of(r))
        assertFalse(r.phones!![1].online)
    }

    @Test fun `use-board errors read as words`() {
        assertEquals("A task is running on the board. Try when it ends.", BoardHolder.explainUseError("busy", "a task is running on this board"))
        assertEquals("iPhone hasn't connected yet", BoardHolder.explainUseError("bad_request", "iPhone hasn't connected yet"))
        assertEquals("/app/use-board", SetupContract.ROUTE_USE_BOARD)
    }
}
