package app.neon.phone.sheet

import android.graphics.Bitmap
import app.neon.phone.core.ScreenShare
import java.io.ByteArrayOutputStream

/** Turns the screenshot Android handed the assistant into the JPEG that is sent to the gateway. Call off the main thread. */
object ScreenCapture {
    /** Only the part inside [crop] (left, top, right, bottom in screenshot pixels) is encoded, so nothing else on the screen leaves the phone. */
    fun toJpeg(shot: Bitmap, crop: IntArray): ByteArray {
        val soft = if (shot.config == Bitmap.Config.HARDWARE) shot.copy(Bitmap.Config.ARGB_8888, false) else shot
        val l = crop[0].coerceIn(0, soft.width - 1); val t = crop[1].coerceIn(0, soft.height - 1)
        val part = Bitmap.createBitmap(soft, l, t, (crop[2] - l).coerceIn(1, soft.width - l), (crop[3] - t).coerceIn(1, soft.height - t))
        val (w, h) = ScreenShare.targetSize(part.width, part.height)
        val scaled = if (w == part.width && h == part.height) part else Bitmap.createScaledBitmap(part, w, h, true)
        val out = ByteArrayOutputStream()
        scaled.compress(Bitmap.CompressFormat.JPEG, ScreenShare.JPEG_QUALITY, out)
        if (scaled !== part) scaled.recycle()
        if (part !== soft) part.recycle()
        if (soft !== shot) soft.recycle()
        return out.toByteArray()
    }
}
