package app.neon.phone

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.view.WindowInsets
import android.webkit.*
import android.widget.Button
import android.widget.FrameLayout
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import app.neon.phone.core.NetPolicy
import app.neon.phone.core.VoiceBridge
import app.neon.phone.voice.VoiceSession
import app.neon.phone.net.GatewaySettings
import app.neon.phone.sheet.AssistActivity
import java.net.URL
import app.neon.phone.BuildConfig

class HomeActivity : Activity() {

    companion object {
        /** Neon's address when pairing did not give one (a build may carry it); pairing stores the real one in GatewaySettings.shellUrl. */
        val DEFAULT_URL: String = BuildConfig.DEFAULT_NEON_URL
        private val TRUSTED_SUFFIX: String = BuildConfig.TRUSTED_SUFFIX
    }

    private lateinit var webView: WebView
    private lateinit var root: FrameLayout
    private lateinit var errorPanel: FrameLayout
    private var base: String = DEFAULT_URL
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private val FILE_REQ = 4711
    private var errorShowing = false // the error page's own load must not hide its Retry/Settings buttons
    private var baseHost = ""
    private val MIC_REQ = 4712
    private var micAsked = false // the permission prompt is up: a second NeonVoice.start() meanwhile must not stack another
    private val voiceListener = VoiceSession.Listener { state, level -> pushVoice(state, level) }

    /** Only Neon's own pages may drive the microphone or hear about it (the bridge is injected into every frame, but navigation is limited to these hosts). */
    private fun trustedPage(): Boolean {
        val host = runCatching { webView.url?.let { Uri.parse(it).host } }.getOrNull() ?: return false
        return host == baseHost || (TRUSTED_SUFFIX.isNotEmpty() && host.endsWith(TRUSTED_SUFFIX))
    }

    private fun pushVoice(state: VoiceBridge.State, level: Double) {
        if (!this::webView.isInitialized || !trustedPage()) return
        webView.evaluateJavascript(VoiceBridge.stateScript(state, level), null)
    }

    private fun startVoice() {
        if (!trustedPage() || micAsked) return
        when (VoiceSession.start(this)) {
            VoiceSession.StartResult.NEEDS_MIC -> { micAsked = true; requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), MIC_REQ) }
            VoiceSession.StartResult.NO_GATEWAY -> Toast.makeText(this, "Neon isn't connected to the gateway yet. Check Settings.", Toast.LENGTH_LONG).show()
            VoiceSession.StartResult.IN_CALL -> Toast.makeText(this, "Can't listen while a call is using the microphone.", Toast.LENGTH_LONG).show()
            VoiceSession.StartResult.FAILED -> Toast.makeText(this, "Voice conversation could not start.", Toast.LENGTH_LONG).show()
            else -> {} // started, already running, or the talk sheet has the microphone
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != MIC_REQ) return
        micAsked = false
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) { startVoice(); return }
        // Denied: the page sees the error state, and the existing voice screen opens; it explains where to switch the microphone on and still takes typed questions.
        VoiceSession.reportError("microphone permission denied")
        startActivity(Intent(this, AssistActivity::class.java))
    }

    override fun onStop() {
        VoiceSession.stop("the app went to the background") // a conversation never keeps listening behind your back
        super.onStop()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val gs = GatewaySettings(this)
        val override = gs.shellUrl
        if (override != null && override.isNotBlank()) base = override
        if (base.isBlank()) { showAddressSetup(gs); return }

        root = FrameLayout(this)
        root.setBackgroundColor(0xFF0E1118.toInt())
        setContentView(root)

        window.statusBarColor = 0xFF0E1118.toInt()
        window.navigationBarColor = 0xFF0E1118.toInt()

        root.setOnApplyWindowInsetsListener { v, insets ->
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                // The keyboard counts too: on Android 15 (targetSdk 35) the window no longer resizes for it, so pad the web view's bottom
                // by the keyboard height and the page's chat input stays visible above it.
                val s = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.ime())
                v.setPadding(s.left, s.top, s.right, s.bottom)
            } else {
                @Suppress("DEPRECATION")
                v.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
            }
            insets
        }

        webView = WebView(this)
        webView.setBackgroundColor(0xFF0E1118.toInt())
        val wvParams = FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT
        )
        root.addView(webView, wvParams)

        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.mediaPlaybackRequiresUserGesture = true
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.setSupportZoom(false)
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        settings.userAgentString = settings.userAgentString + " NeonApp/1"

        val cm = CookieManager.getInstance()
        cm.setAcceptCookie(true)
        cm.setAcceptThirdPartyCookies(webView, false)

        webView.addJavascriptInterface(object {
            @android.webkit.JavascriptInterface
            fun openSheet() {
                runOnUiThread {
                    startActivity(Intent(this@HomeActivity, AssistActivity::class.java))
                }
            }
            @android.webkit.JavascriptInterface
            fun openSettings() {
                runOnUiThread {
                    startActivity(Intent(this@HomeActivity, MainActivity::class.java))
                }
            }
        }, "NeonApp")

        // Hands-free voice conversation, driven by the page (the dome's press-and-hold). The session itself lives in VoiceSession + VoiceService,
        // so it keeps going while the page navigates between workbenches; the page hears about it through window.neonVoiceState(state, level).
        webView.addJavascriptInterface(object {
            @android.webkit.JavascriptInterface
            fun start() { runOnUiThread { startVoice() } }
            @android.webkit.JavascriptInterface
            fun stop() { runOnUiThread { VoiceSession.stop("the page asked") } }
        }, "NeonVoice")
        VoiceSession.addListener(voiceListener)

        // The page's paperclip (<input type=file>) needs a chooser, which a bare WebView does not provide.
        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = cb
                return try {
                    startActivityForResult(params.createIntent(), FILE_REQ)
                    true
                } catch (e: Exception) {
                    fileCallback = null
                    cb.onReceiveValue(null)
                    false
                }
            }
        }

        baseHost = try { URL(base).host } catch (e: Exception) { "" }
        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val uri = request.url
                if (uri.scheme == "https") {
                    if (uri.host == baseHost || (TRUSTED_SUFFIX.isNotEmpty() && uri.host?.endsWith(TRUSTED_SUFFIX) == true)) {
                        return false
                    }
                }
                if (uri.scheme == "http" || uri.scheme == "https") {
                    startActivity(Intent(Intent.ACTION_VIEW, uri))
                    return true
                }
                return true
            }
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (!request.isForMainFrame) return
                errorShowing = true
                showOffline(error.description?.toString() ?: "Unknown error")
            }
            override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
                if (url.startsWith("http")) errorShowing = false
            }
            override fun onPageFinished(view: WebView, url: String) {
                if (!errorShowing) hideOffline()
                pushVoice(VoiceSession.state, VoiceSession.level) // a new page (another workbench) starts blank: tell it where a running conversation is
            }
        }

        errorPanel = FrameLayout(this)
        errorPanel.setBackgroundColor(app.neon.phone.ui.Neon.PANEL)
        errorPanel.setPadding(24, 20, 24, 20)
        errorPanel.visibility = View.GONE
        val panelParams = FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.WRAP_CONTENT
        )
        panelParams.gravity = android.view.Gravity.BOTTOM
        errorPanel.layoutParams = panelParams

        val retryBtn = Button(this)
        retryBtn.text = "Retry"
        app.neon.phone.ui.Neon.styleButton(retryBtn, primary = true)
        retryBtn.setOnClickListener {
            errorShowing = false
            hideOffline()
            webView.loadUrl(base)
        }
        val settingsBtn = Button(this)
        settingsBtn.text = "Settings"
        app.neon.phone.ui.Neon.styleButton(settingsBtn)
        settingsBtn.setOnClickListener {
            startActivity(Intent(this@HomeActivity, MainActivity::class.java))
        }
        val row = android.widget.LinearLayout(this)
        row.orientation = android.widget.LinearLayout.HORIZONTAL
        row.addView(retryBtn, android.widget.LinearLayout.LayoutParams(0, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        row.addView(settingsBtn, android.widget.LinearLayout.LayoutParams(0, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        errorPanel.addView(row)
        root.addView(errorPanel)

        if (savedInstanceState?.let { webView.restoreState(it) } == null) webView.loadUrl(base)
    }

    /** Text chat needs Neon's web address, but does not need a paired phone gateway. */
    private fun showAddressSetup(settings: GatewaySettings) {
        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(32, 48, 32, 32)
            setBackgroundColor(0xFF0E1118.toInt())
        }
        panel.addView(TextView(this).apply {
            text = "Open Neon"
            textSize = 24f
            setTextColor(0xFFEEF1F9.toInt())
        })
        panel.addView(TextView(this).apply {
            text = "Enter your Neon address to use text chat. You can pair the phone gateway later for voice and phone actions."
            setTextColor(0xFF9AA3BD.toInt())
        })
        val address = EditText(this).apply {
            hint = "https://neon.example.com"
            inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine(true)
        }
        panel.addView(address)
        panel.addView(Button(this).apply {
            text = "Open text chat"
            setOnClickListener {
                val url = NetPolicy.normalizeBase(address.text.toString())
                if (url == null) { address.error = "Enter an HTTPS address, or a private LAN address"; return@setOnClickListener }
                settings.shellUrl = url
                base = url
                recreate()
            }
        })
        panel.addView(Button(this).apply {
            text = "Pair phone gateway"
            setOnClickListener { startActivity(Intent(this@HomeActivity, MainActivity::class.java)) }
        })
        setContentView(panel)
    }

    private fun showOffline(msg: String) {
        val safe = msg.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        val html = "<html><body style='background:radial-gradient(600px 300px at 15% 0,rgba(19,217,255,.18),transparent 70%),radial-gradient(600px 300px at 90% 0,rgba(139,92,246,.16),transparent 72%),#0E1118;color:#EEF1F9;font-family:sans-serif;text-align:center;padding:40px;'>" +
                "<h2 style='margin-bottom:6px'>Cannot reach Neon</h2><p style='color:#9AA3BD'>$safe</p></body></html>"
        webView.loadDataWithBaseURL(null, html, "text/html", "utf-8", null)
        errorPanel.visibility = View.VISIBLE
    }

    private fun hideOffline() {
        errorPanel.visibility = View.GONE
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (this::webView.isInitialized) webView.saveState(outState)
    }

    override fun onPause() {
        super.onPause()
        CookieManager.getInstance().flush()
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == FILE_REQ) {
            fileCallback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data))
            fileCallback = null
            return
        }
        super.onActivityResult(requestCode, resultCode, data)
    }

    override fun onDestroy() {
        VoiceSession.removeListener(voiceListener)
        super.onDestroy()
        if (this::webView.isInitialized) webView.destroy()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        // Back does nothing here, on purpose (by request). The user presses it to close the keyboard; the system hides the keyboard before Back reaches the
        // activity, and a second press used to walk back through the tabs to the Home dashboard. Leave the app with the Home button or the recents screen.
    }
}
