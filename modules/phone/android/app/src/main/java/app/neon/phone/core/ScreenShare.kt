package app.neon.phone.core

/** Sizing for a shared screenshot: big enough to read small text, small enough to send over the tailnet in a few frames. */
object ScreenShare {
    const val MAX_SIDE = 1920
    const val JPEG_QUALITY = 80

    /** The size to scale a [w] x [h] screenshot to so its longer side is at most [maxSide]; never enlarges, never returns 0. */
    fun targetSize(w: Int, h: Int, maxSide: Int = MAX_SIDE): Pair<Int, Int> {
        val longest = maxOf(w, h)
        if (w <= 0 || h <= 0 || longest <= maxSide) return maxOf(w, 1) to maxOf(h, 1)
        val f = maxSide.toDouble() / longest
        return maxOf(1, Math.round(w * f).toInt()) to maxOf(1, Math.round(h * f).toInt())
    }
}
