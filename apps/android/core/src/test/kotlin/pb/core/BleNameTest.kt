package pb.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The same cases as contracts/test/schemas.test.ts "clickerIdFromName reads the id from every generation…". */
class BleNameTest {
    @Test fun `clickerIdFromName reads the id from every generation of the Bluetooth name`() {
        assertEquals("F429", BleName.clickerIdFromName("Phonepilot Keyboard F429-A"))
        assertEquals("F429", BleName.clickerIdFromName("Phonepilot Keyboard f429"))
        assertEquals("F429", BleName.clickerIdFromName("Tappet Keyboard F429-A"))
        assertEquals("F429", BleName.clickerIdFromName("Tappet Keyboard f429"))
        assertEquals("3B9D", BleName.clickerIdFromName("Clicker-3B9D-T"))
        assertEquals("3B9D", BleName.clickerIdFromName("Clicker-3B9D"))
        assertEquals("00AF", BleName.clickerIdFromName("PhoneBridge-00AF-R"))
        for (no in listOf("Phonepilot", "Phonepilot Keyboard", "Phonepilot Keyboard F4", "Phonepilot Keyboard F429-AB", "Tappet Keyboard",
            "Office F429", "Clicker", "", null)) {
            assertNull(no.toString(), BleName.clickerIdFromName(no))
        }
        assertTrue(BleName.isClickerBleName("Phonepilot")) // what a 0.3.7+ Keyboard advertises
        assertTrue(BleName.isClickerBleName(" Phonepilot "))
        assertTrue(BleName.isClickerBleName("Tappet Keyboard")) // what a 0.3.6 Keyboard advertises
        assertTrue(BleName.isClickerBleName("Phonepilot Keyboard F429-A"))
        assertTrue(BleName.isClickerBleName("Tappet Keyboard F429-A"))
        assertTrue(BleName.isClickerBleName("Clicker-F429-T"))
        assertFalse(BleName.isClickerBleName("Magic Keyboard"))
        assertFalse(BleName.isClickerBleName("Phonepilot Keyboard"))
        assertFalse(BleName.isClickerBleName("Phonepilot Pro"))
    }

    @Test fun `constants match the contract`() {
        assertEquals("0.3.7", BleName.FW)
        assertEquals("0.3.6", BleName.TAPPET_FW)
        assertEquals("Phonepilot Keyboard", BleName.PREFIX)
        assertEquals(listOf("Phonepilot", "Tappet Keyboard"), BleName.ADV_NAMES)
        assertEquals(listOf("Phonepilot Keyboard", "Tappet Keyboard", "Clicker", "PhoneBridge"), BleName.PREFIXES)
    }
}
