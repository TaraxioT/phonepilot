package pb.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The same cases as contracts/test/schemas.test.ts "clickerIdFromName reads the id from every generation…". */
class BleNameTest {
    @Test fun `clickerIdFromName reads the id from every generation of the Bluetooth name`() {
        assertEquals("F429", BleName.clickerIdFromName("Tappet Keyboard F429-A"))
        assertEquals("F429", BleName.clickerIdFromName("Tappet Keyboard f429"))
        assertEquals("3B9D", BleName.clickerIdFromName("Clicker-3B9D-T"))
        assertEquals("3B9D", BleName.clickerIdFromName("Clicker-3B9D"))
        assertEquals("00AF", BleName.clickerIdFromName("PhoneBridge-00AF-R"))
        for (no in listOf("Tappet Keyboard", "Tappet Keyboard F4", "Tappet Keyboard F429-AB", "Office F429", "Clicker", "", null)) {
            assertNull(no.toString(), BleName.clickerIdFromName(no))
        }
        assertTrue(BleName.isClickerBleName("Tappet Keyboard"))
        assertTrue(BleName.isClickerBleName("Tappet Keyboard F429-A"))
        assertTrue(BleName.isClickerBleName("Clicker-F429-T"))
        assertFalse(BleName.isClickerBleName("Magic Keyboard"))
    }

    @Test fun `constants match the contract`() {
        assertEquals("0.3.6", BleName.FW)
        assertEquals("Tappet Keyboard", BleName.PREFIX)
        assertEquals(listOf("Tappet Keyboard", "Clicker", "PhoneBridge"), BleName.PREFIXES)
    }
}
