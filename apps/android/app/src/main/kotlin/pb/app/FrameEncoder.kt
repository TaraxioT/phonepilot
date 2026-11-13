package pb.app

import android.graphics.Bitmap
import android.media.Image
import pb.core.Blank
import pb.core.JpegFit
import java.io.ByteArrayOutputStream

object FrameEncoder {
    /** Copies an RGBA_8888 [Image] into a Bitmap (row padding cropped). Call while the image is still open. */
    fun toBitmap(image: Image): Bitmap {
        val plane = image.planes[0]
        val rowPx = plane.rowStride / plane.pixelStride
        val full = Bitmap.createBitmap(rowPx, image.height, Bitmap.Config.ARGB_8888)
        full.copyPixelsFromBuffer(plane.buffer.rewind())
        if (rowPx == image.width) return full
        return Bitmap.createBitmap(full, 0, 0, image.width, image.height).also { full.recycle() }
    }

    /** Luminance stats over a 48×96 nearest-neighbour sample: enough to tell a blacked-out frame. */
    fun lumaStats(src: Bitmap): Blank.Stats {
        val small = Bitmap.createScaledBitmap(src, 48, 96, false)
        val px = IntArray(small.width * small.height)
        small.getPixels(px, 0, small.width, 0, 0, small.width, small.height)
        if (small !== src) small.recycle()
        return Blank.stats(px)
    }

    data class Jpeg(val bytes: ByteArray, val w: Int, val h: Int, val scaled: Bitmap)

    /** Scales so the longest side ≤ [maxSide], then encodes within the 512 KiB rule. Null → `too_large`. */
    fun encode(src: Bitmap, maxSide: Int, quality: Double): Jpeg? {
        val (w, h) = JpegFit.scaledSize(src.width, src.height, maxSide)
        val scaled = if (w == src.width && h == src.height) src else Bitmap.createScaledBitmap(src, w, h, true)
        val out = ByteArrayOutputStream(256 * 1024)
        val bytes = JpegFit.fit(quality) { q ->
            out.reset()
            scaled.compress(Bitmap.CompressFormat.JPEG, q, out)
            out.toByteArray()
        } ?: return null
        return Jpeg(bytes, w, h, scaled)
    }
}
