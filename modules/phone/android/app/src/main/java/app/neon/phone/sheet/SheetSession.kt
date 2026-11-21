package app.neon.phone.sheet

import android.content.Context
import android.graphics.Bitmap
import android.os.Bundle
import android.service.voice.VoiceInteractionSession
import android.view.View

/** The assistant gesture when Android uses the voice-interaction route: a thin shell around [SheetController]. */
class SheetSession(ctx: Context) : VoiceInteractionSession(ctx) {
    private val sheet = SheetController(ctx) { hide() }
    override fun onCreateContentView(): View = sheet.createView()
    override fun onShow(args: Bundle?, showFlags: Int) { super.onShow(args, showFlags); sheet.show() }
    override fun onHandleScreenshot(screenshot: Bitmap?) { sheet.onScreenshot(screenshot) }
    override fun onHide() { sheet.dismiss(); super.onHide() }
    override fun onDestroy() { sheet.destroy(); super.onDestroy() }
}
