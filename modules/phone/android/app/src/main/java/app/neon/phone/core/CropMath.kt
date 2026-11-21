package app.neon.phone.core

/** Where a finger drag on a fitted screenshot lands in the screenshot's own pixels. Pure arithmetic so it can be tested without Android. */
object CropMath {
    class Fit(val left: Float, val top: Float, val scale: Float)

    /** The screenshot ([bw] x [bh]) drawn centred and as large as fits in a [vw] x [vh] view, never distorted. */
    fun fit(vw: Int, vh: Int, bw: Int, bh: Int): Fit {
        if (vw <= 0 || vh <= 0 || bw <= 0 || bh <= 0) return Fit(0f, 0f, 1f)
        val s = minOf(vw.toFloat() / bw, vh.toFloat() / bh)
        return Fit((vw - bw * s) / 2f, (vh - bh * s) / 2f, s)
    }

    /** A drag from (x0,y0) to (x1,y1) in view pixels, in any direction, as [left, top, right, bottom] in screenshot pixels, clamped to it.
     *  Null when the drag is shorter than [minViewPx] on either side (a tap or a wobble is not a selection). */
    fun toBitmapRect(x0: Float, y0: Float, x1: Float, y1: Float, fit: Fit, bw: Int, bh: Int, minViewPx: Float): IntArray? {
        if (Math.abs(x1 - x0) < minViewPx || Math.abs(y1 - y0) < minViewPx || bw <= 0 || bh <= 0) return null
        fun cx(x: Float) = ((x - fit.left) / fit.scale).coerceIn(0f, bw.toFloat())
        fun cy(y: Float) = ((y - fit.top) / fit.scale).coerceIn(0f, bh.toFloat())
        val l = Math.round(minOf(cx(x0), cx(x1))); val r = Math.round(maxOf(cx(x0), cx(x1)))
        val t = Math.round(minOf(cy(y0), cy(y1))); val b = Math.round(maxOf(cy(y0), cy(y1)))
        return if (r - l < 8 || b - t < 8) null else intArrayOf(l, t, r, b)
    }
}
