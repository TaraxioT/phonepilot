package pb.core

/**
 * Android 15+ screen-share protection blacks out apps that mark their content sensitive (WhatsApp chats, for one).
 * The pixels go black, the accessibility tree doesn't. This tells the two apart from a genuinely dark screen.
 */
object Blank {
    data class Stats(val meanLuma: Double, val variance: Double, val samples: Int)

    /** Mean and variance of luminance (0..1, Rec. 709) over ARGB pixels (a sample is enough). */
    fun stats(argb: IntArray): Stats {
        if (argb.isEmpty()) return Stats(0.0, 0.0, 0)
        var sum = 0.0
        var sumSq = 0.0
        for (p in argb) {
            val l = (0.2126 * ((p shr 16) and 0xFF) + 0.7152 * ((p shr 8) and 0xFF) + 0.0722 * (p and 0xFF)) / 255.0
            sum += l; sumSq += l * l
        }
        val mean = sum / argb.size
        return Stats(mean, (sumSq / argb.size - mean * mean).coerceAtLeast(0.0), argb.size)
    }

    /** Effectively black: dark and flat. A dark-mode screen with any text has far more variance than this. */
    fun isBlank(s: Stats, maxMean: Double = 0.02, maxVariance: Double = 0.0005): Boolean =
        s.samples > 0 && s.meanLuma < maxMean && s.variance < maxVariance

    /** The frame is hidden by the foreground app: black pixels, but another app's layout is there to read. */
    fun hidden(s: Stats, a11yNodes: Int, fg: String?, self: String): Boolean =
        isBlank(s) && a11yNodes > 0 && fg != null && fg != self
}
