package pb.core

import kotlin.math.max
import kotlin.math.roundToInt

/** Size rules for frame JPEGs: longest side ≤ maxSide, payload ≤ [Messages.MAX_JPEG_BYTES]. */
object JpegFit {
    /** Target size with the longest side at most [maxSide]; aspect kept, never upscaled. */
    fun scaledSize(w: Int, h: Int, maxSide: Int): Pair<Int, Int> {
        val longest = max(w, h)
        if (longest <= maxSide) return w to h
        val s = maxSide.toDouble() / longest
        return max(1, (w * s).roundToInt()) to max(1, (h * s).roundToInt())
    }

    /**
     * Encodes at [quality] (0..1), then lowers it in steps of 0.1 until the JPEG fits in [maxBytes].
     * [encode] takes an integer quality 0..100. Returns null (→ `too_large`) if quality 0.1 still doesn't fit.
     */
    fun fit(quality: Double, maxBytes: Int = Messages.MAX_JPEG_BYTES, encode: (Int) -> ByteArray): ByteArray? {
        var q = (quality * 100).roundToInt()
        while (q >= 10) {
            val bytes = encode(q)
            if (bytes.size <= maxBytes) return bytes
            q -= 10
        }
        return null
    }
}
