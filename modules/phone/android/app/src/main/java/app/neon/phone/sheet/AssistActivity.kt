package app.neon.phone.sheet

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.os.Bundle
import android.view.WindowManager

/**
 * The assistant gesture when Android launches the default assistant as a plain ACTION_ASSIST activity (Samsung does this),
 * and the "Open the assistant sheet" test button in the app. Same sheet as the voice-interaction route.
 */
class AssistActivity : Activity() {
    private lateinit var sheet: SheetController

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        sheet = SheetController(this) { finish() }
        sheet.requestMic = { requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_MIC) }
        setContentView(sheet.createView())
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_MIC) sheet.onMicResult(grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED)
    }

    private companion object { const val REQ_MIC = 71 }

    override fun onStart() { super.onStart(); sheet.show() }
    override fun onStop() { sheet.dismiss(); super.onStop() }
    override fun onDestroy() { sheet.destroy(); super.onDestroy() }
}
