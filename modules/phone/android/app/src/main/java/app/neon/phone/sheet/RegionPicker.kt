package app.neon.phone.sheet

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.view.MotionEvent
import android.view.View
import app.neon.phone.core.CropMath

/** The screenshot, dimmed, where the user drags a box over the part to share (like Circle to Search). On release [onPicked] gets the box in screenshot pixels. */
class RegionPicker(ctx: Context, private val shot: Bitmap, private val onPicked: (IntArray) -> Unit, private val onTooSmall: () -> Unit) : View(ctx) {
    private val density = ctx.resources.displayMetrics.density
    private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val dim = Paint().apply { color = Color.parseColor("#B0000000") }
    private val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.parseColor("#22D3EE"); style = Paint.Style.STROKE; strokeWidth = 3f * density }
    private var x0 = 0f; private var y0 = 0f; private var x1 = 0f; private var y1 = 0f
    private var dragging = false

    private fun fit() = CropMath.fit(width, height, shot.width, shot.height)

    override fun onDraw(c: Canvas) {
        val f = fit()
        val dest = RectF(f.left, f.top, f.left + shot.width * f.scale, f.top + shot.height * f.scale)
        c.drawBitmap(shot, null, dest, paint)
        c.drawRect(0f, 0f, width.toFloat(), height.toFloat(), dim)
        if (dragging) {
            val sel = RectF(minOf(x0, x1), minOf(y0, y1), maxOf(x0, x1), maxOf(y0, y1))
            sel.intersect(dest)
            c.save(); c.clipRect(sel); c.drawBitmap(shot, null, dest, paint); c.restore()  // the chosen part shows undimmed
            c.drawRect(sel, edge)
        }
    }

    override fun onTouchEvent(e: MotionEvent): Boolean {
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> { x0 = e.x; y0 = e.y; x1 = e.x; y1 = e.y; dragging = true; invalidate() }
            MotionEvent.ACTION_MOVE -> { x1 = e.x; y1 = e.y; invalidate() }
            MotionEvent.ACTION_UP -> {
                x1 = e.x; y1 = e.y; dragging = false; invalidate()
                val r = CropMath.toBitmapRect(x0, y0, x1, y1, fit(), shot.width, shot.height, 40f * density)
                if (r != null) onPicked(r) else onTooSmall()
            }
            MotionEvent.ACTION_CANCEL -> { dragging = false; invalidate() }
        }
        return true
    }
}
