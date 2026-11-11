package pb.core

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class JpegFitTest {
    @Test fun scalesLongestSideDown() {
        assertEquals(461 to 1024, JpegFit.scaledSize(1440, 3200, 1024))
        assertEquals(1024 to 461, JpegFit.scaledSize(3200, 1440, 1024))
    }

    @Test fun neverUpscales() {
        assertEquals(720 to 1600, JpegFit.scaledSize(720, 1600, 1600))
        assertEquals(300 to 600, JpegFit.scaledSize(300, 600, 1024))
    }

    @Test fun keepsRequestedQualityWhenItFits() {
        val tried = mutableListOf<Int>()
        val out = JpegFit.fit(0.7, maxBytes = 100) { q -> tried += q; ByteArray(50) }
        assertEquals(listOf(70), tried)
        assertEquals(50, out!!.size)
    }

    @Test fun shrinksQualityInStepsOfTenToFit() {
        val tried = mutableListOf<Int>()
        val out = JpegFit.fit(0.7, maxBytes = 100) { q -> tried += q; ByteArray(q * 3) } // fits at q=30
        assertEquals(listOf(70, 60, 50, 40, 30), tried)
        assertArrayEquals(ByteArray(90), out)
    }

    @Test fun nullWhenEvenLowestQualityIsTooLarge() {
        val tried = mutableListOf<Int>()
        assertNull(JpegFit.fit(0.35, maxBytes = 10) { q -> tried += q; ByteArray(1000) })
        assertEquals(listOf(35, 25, 15), tried)
    }
}
