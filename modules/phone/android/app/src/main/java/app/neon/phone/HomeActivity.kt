package app.neon.phone

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.net.Uri
import android.os.Bundle
import android.speech.tts.TextToSpeech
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
import app.neon.phone.core.SignIn
import app.neon.phone.core.VoiceBridge
import app.neon.phone.net.SignInProbe
import app.neon.phone.voice.VoiceSession
import app.neon.phone.net.GatewaySettings
import app.neon.phone.sheet.AssistActivity
import java.net.URL
import java.util.Locale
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
    private var signInHost: String? = null // the confirmed sign-in server (Authelia) for this Neon; its pages open inside the app
    private var askingSignIn = false
    @Volatile private var pageTrusted = false // Neon's own page is showing (updated on the UI thread; the bridge threads read it)
    private var pairingFromPage = false
    private val MIC_REQ = 4712
    private val NOTIF_REQ = 4713
    private var apkDownload = -1L          // the app update being downloaded (its installer opens when it is done)
    private var pendingInstall: Uri? = null // waiting for "Install unknown apps" to be allowed for Neon
    private var downloadsWatched = false
    private val downloadDone = object : android.content.BroadcastReceiver() {
        override fun onReceive(c: android.content.Context, i: Intent) {
            val id = i.getLongExtra(android.app.DownloadManager.EXTRA_DOWNLOAD_ID, -1)
            if (id >= 0 && id == apkDownload) { apkDownload = -1; installDownloaded(id) }
        }
    }
    private var micAsked = false // the permission prompt is up: a second NeonVoice.start() meanwhile must not stack another
    private val voiceListener = VoiceSession.Listener { state, level -> pushVoice(state, level) }
    private var audioDeviceCb: AudioDeviceCallback? = null
    private var pageTts: TextToSpeech? = null
    private var pageTtsReady = false
    private var pendingSpeak: Pair<String, Float>? = null

    /** Only Neon's own pages may drive the microphone or hear about it (the bridge is injected into every frame, but navigation is limited to these hosts). */
    private fun isTrustedUrl(url: String?): Boolean {
        val host = runCatching { url?.let { Uri.parse(it).host } }.getOrNull() ?: return false
        return host == baseHost || (TRUSTED_SUFFIX.isNotEmpty() && host.endsWith(TRUSTED_SUFFIX))
    }

    private fun trustedPage(): Boolean = isTrustedUrl(webView.url)

    private fun pushVoice(state: VoiceBridge.State, level: Double) {
        if (!this::webView.isInitialized || !trustedPage()) return
        webView.evaluateJavascript(VoiceBridge.stateScript(state, level), null)
    }

    private fun currentOutputRoute(): VoiceBridge.OutputRoute = runCatching {
        val am = getSystemService(AudioManager::class.java)
        val types = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).map { it.type }
        VoiceBridge.outputRouteForDeviceTypes(types)
    }.getOrDefault(VoiceBridge.OutputRoute.SPEAKER)

    private fun pushOutputRoute() {
        if (!this::webView.isInitialized || !trustedPage()) return
        webView.evaluateJavascript(VoiceBridge.outputRouteScript(currentOutputRoute()), null)
    }

    private fun speakPageText(raw: String, speed: Float) {
        if (!trustedPage()) return
        val text = raw.trim()
        if (text.isEmpty()) return
        val rate = VoiceBridge.clampSpeechRate(speed)
        if (pageTts == null) {
            pendingSpeak = text to rate
            pageTts = TextToSpeech(applicationContext) { code ->
                runOnUiThread {
                    if (isDestroyed) return@runOnUiThread
                    pageTtsReady = code == TextToSpeech.SUCCESS
                    if (pageTtsReady) {
                        pageTts?.language = Locale.getDefault()
                        val queued = pendingSpeak
                        pendingSpeak = null
                        if (queued != null && trustedPage()) {
                            pageTts?.setSpeechRate(queued.second)
                            pageTts?.speak(queued.first, TextToSpeech.QUEUE_FLUSH, null, "neon-page-tts")
                        }
                    } else {
                        pendingSpeak = null
                    }
                }
            }
            return
        }
        if (!pageTtsReady) {
            pendingSpeak = text to rate
            return
        }
        pageTts?.setSpeechRate(rate)
        pageTts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "neon-page-tts")
    }

    private fun stopPageTts() {
        pendingSpeak = null
        runCatching { pageTts?.stop() }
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
        if (override != null) base = override.trim() // blank = the person chose "Change Neon server": ask again, even over a build's default
        if (base.isBlank()) { showAddressSetup(gs); return }
        signInHost = SignIn.host(gs.signInUrl)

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
        settings.mediaPlaybackRequiresUserGesture = false
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.setSupportZoom(false)
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        settings.userAgentString = settings.userAgentString + " NeonApp/1 NeonPhone/" + BuildConfig.VERSION_NAME // Neon's pages can tell which app version is asking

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
            /** Neon's Settings > Devices "Pair this phone": {urls: [the gateway's addresses, in order], code, name}. The result comes back through
             *  window.neonPairResult({ok, message}). Only Neon's own page may ask. */
            @android.webkit.JavascriptInterface
            fun pairGateway(json: String) { runOnUiThread { pairFromPage(json) } }
            /** Neon's Settings > Devices "Update this app": download the app from this Neon and open Android's installer. */
            @android.webkit.JavascriptInterface
            fun updateApp() { runOnUiThread { if (trustedPage()) download("${base.trimEnd('/')}/downloads/neon-phone.apk", "attachment; filename=\"neon-phone.apk\"", "application/vnd.android.package-archive", fromPage = true) } }
            /** What Neon's page shows about this app: its version and whether (and as what) it is paired. Nothing for any other page. */
            @android.webkit.JavascriptInterface
            fun appInfo(): String {
                if (!pageTrusted) return "{}"
                val g = GatewaySettings(this@HomeActivity)
                return org.json.JSONObject().put("version", BuildConfig.VERSION_NAME).put("model", android.os.Build.MODEL)
                    .put("paired", g.paired).put("deviceName", g.deviceName ?: "").put("gateway", g.baseUrl ?: "").toString()
            }
        }, "NeonApp")

        // Hands-free voice conversation (driven by the dome) plus in-page speaker bridge (headphone detection and fallback TTS).
        webView.addJavascriptInterface(object {
            @android.webkit.JavascriptInterface
            fun start() { runOnUiThread { startVoice() } }
            @android.webkit.JavascriptInterface
            fun stop() { runOnUiThread { stopPageTts(); VoiceSession.stop("the page asked") } }
            @android.webkit.JavascriptInterface
            fun outputRoute(): String = if (pageTrusted) currentOutputRoute().wire else "unknown"
            @android.webkit.JavascriptInterface
            fun speak(text: String, speed: Float) { runOnUiThread { speakPageText(text, speed) } }
            @android.webkit.JavascriptInterface
            fun speak(text: String) { runOnUiThread { speakPageText(text, 1.0f) } }
        }, "NeonVoice")
        VoiceSession.addListener(voiceListener)
        val deviceCb = object : AudioDeviceCallback() {
            override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) { runOnUiThread { pushOutputRoute() } }
            override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) { runOnUiThread { pushOutputRoute() } }
        }
        audioDeviceCb = deviceCb
        runCatching { getSystemService(AudioManager::class.java).registerAudioDeviceCallback(deviceCb, null) }

        // Links to files on Neon (the add-ons' downloads, the app's own update) download with the page's sign-in; a bare web view ignores them.
        webView.setDownloadListener { url, _, disposition, mime, _ -> download(url, disposition, mime) }
        val filter = android.content.IntentFilter(android.app.DownloadManager.ACTION_DOWNLOAD_COMPLETE)
        if (android.os.Build.VERSION.SDK_INT >= 33) registerReceiver(downloadDone, filter, RECEIVER_EXPORTED) else @Suppress("UnspecifiedRegisterReceiverFlag") registerReceiver(downloadDone, filter)
        downloadsWatched = true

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
                if (uri.scheme == "https" && SignIn.inApp(uri.host, baseHost, signInHost, TRUSTED_SUFFIX)) return false
                if (uri.scheme == "http" && base.startsWith("http://") && uri.host == baseHost) return false // a LAN Neon without HTTPS
                // Neon sending the whole page somewhere else is its sign-in (Authelia). Which server that is differs per install, so ask once.
                if (uri.scheme == "https" && request.isForMainFrame && request.isRedirect) { askSignIn(uri); return true }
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
                pageTrusted = isTrustedUrl(url)
                if (url.startsWith("http")) errorShowing = false
            }
            override fun onPageFinished(view: WebView, url: String) {
                pageTrusted = trustedPage()
                if (!errorShowing) hideOffline()
                pushVoice(VoiceSession.state, VoiceSession.level) // a new page (another workbench) starts blank: tell it where a running conversation is
                pushOutputRoute()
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

    /** Pairs this phone with the gateway Neon's page names (the one-tap "Pair this phone"): tries each address in turn, saves the pairing, (re)starts
     *  the connection and tells the page how it went. */
    private fun pairFromPage(json: String) {
        if (!trustedPage() || pairingFromPage) return
        val j = runCatching { org.json.JSONObject(json) }.getOrNull() ?: return replyPair(false, "The app could not read Neon's request.")
        val urls = j.optJSONArray("urls")?.let { a -> (0 until a.length()).map { a.optString(it) } } ?: emptyList()
        val code = j.optString("code").filter(Char::isDigit)
        val name = j.optString("name").ifBlank { android.os.Build.MODEL }
        if (code.length != 8 || urls.isEmpty()) return replyPair(false, "Neon did not send a pairing code and gateway address.")
        pairingFromPage = true
        Thread {
            val r = runCatching { kotlinx.coroutines.runBlocking { app.neon.phone.net.PairClient.pairAny(urls, code, name) } }
            runOnUiThread {
                pairingFromPage = false
                r.onSuccess { (worked, p) ->
                    app.neon.phone.net.Pairing.save(this, worked, p, name, urls)
                    app.neon.phone.net.GatewayService.stop(this); app.neon.phone.net.GatewayService.start(this) // a new pairing replaces any old connection
                    if (android.os.Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
                        requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), NOTIF_REQ) // approval cards arrive as notifications
                    replyPair(true, "Paired as \"$name\" through ${app.neon.phone.core.Routes.label(worked)} ($worked).")
                }.onFailure { e -> replyPair(false, if (e is IllegalStateException) e.message ?: "Pairing failed" else "Pairing failed: ${e.javaClass.simpleName}") }
            }
        }.start()
    }

    private fun replyPair(ok: Boolean, message: String) {
        if (!this::webView.isInitialized || !trustedPage()) return
        val js = org.json.JSONObject().put("ok", ok).put("message", message).toString()
        webView.evaluateJavascript("window.neonPairResult && window.neonPairResult($js)", null)
    }

    /** Downloads a file Neon's page offers, with the page's sign-in, through Android's download manager. Only Neon's own files come this way;
     *  any other link opens in the browser. The app's own update (.apk) opens Android's installer when it is done: you tap Install, because
     *  Android never installs an app silently. */
    private fun download(url: String, disposition: String?, mime: String?, fromPage: Boolean = false) {
        val uri = Uri.parse(url)
        if (uri.host != baseHost || (uri.scheme != "https" && !(uri.scheme == "http" && base.startsWith("http://")))) { runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }; return }
        val name = URLUtil.guessFileName(url, disposition, mime)
        val apk = name.endsWith(".apk") || mime == "application/vnd.android.package-archive"
        val req = android.app.DownloadManager.Request(uri)
            .addRequestHeader("Cookie", CookieManager.getInstance().getCookie(url) ?: "")
            .addRequestHeader("User-Agent", webView.settings.userAgentString)
            .setTitle(name)
            .setNotificationVisibility(android.app.DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
        if (apk) {
            java.io.File(getExternalFilesDir(android.os.Environment.DIRECTORY_DOWNLOADS), name).delete() // not neon-phone-1.apk next time
            req.setDestinationInExternalFilesDir(this, android.os.Environment.DIRECTORY_DOWNLOADS, name)
        } else req.setDestinationInExternalPublicDir(android.os.Environment.DIRECTORY_DOWNLOADS, name)
        val id = runCatching { (getSystemService(DOWNLOAD_SERVICE) as android.app.DownloadManager).enqueue(req) }.getOrElse {
            if (fromPage) replyUpdate(false, "The download could not start: ${it.message}") else Toast.makeText(this, "The download could not start", Toast.LENGTH_LONG).show()
            return
        }
        if (apk) apkDownload = id
        if (fromPage) replyUpdate(true, "Downloading the update… Android will then ask you to tap Install.")
        else Toast.makeText(this, "Downloading $name", Toast.LENGTH_SHORT).show()
    }

    private fun installDownloaded(id: Long) {
        val dm = getSystemService(DOWNLOAD_SERVICE) as android.app.DownloadManager
        val ok = dm.query(android.app.DownloadManager.Query().setFilterById(id))?.use { c ->
            c.moveToFirst() && c.getInt(c.getColumnIndexOrThrow(android.app.DownloadManager.COLUMN_STATUS)) == android.app.DownloadManager.STATUS_SUCCESSFUL } ?: false
        val uri = if (ok) dm.getUriForDownloadedFile(id) else null
        if (uri == null) { replyUpdate(false, "The download did not finish. Check you are signed in to Neon in this app, and that this Neon offers the app (Settings > Add-ons > Phone)."); return }
        if (!packageManager.canRequestPackageInstalls()) { // Android asks once whether Neon may install apps
            pendingInstall = uri
            Toast.makeText(this, "Allow Neon to install apps, then go back", Toast.LENGTH_LONG).show()
            replyUpdate(true, "Allow Neon to install apps (Android asks this once), then go back: the installer opens.")
            runCatching { startActivity(Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName"))) }
            return
        }
        openInstaller(uri)
    }

    private fun openInstaller(uri: Uri) {
        val ok = runCatching { startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess
        replyUpdate(ok, if (ok) "Tap Install. The app restarts on the new version and keeps its pairing." else "Android's installer did not open.")
    }

    override fun onResume() {
        super.onResume()
        pendingInstall?.let { if (packageManager.canRequestPackageInstalls()) { pendingInstall = null; openInstaller(it) } }
    }

    /** How the app update goes: on screen, and on Neon's page when it is open (window.neonUpdateResult). */
    private fun replyUpdate(ok: Boolean, message: String) {
        Toast.makeText(this, message, Toast.LENGTH_LONG).show()
        if (!this::webView.isInitialized || !trustedPage()) return
        val js = org.json.JSONObject().put("ok", ok).put("message", message).toString()
        webView.evaluateJavascript("window.neonUpdateResult && window.neonUpdateResult($js)", null)
    }

    /** Neon is sending the page to a server the person has not confirmed: ask whether it is their own sign-in page before it opens in the app. */
    private fun askSignIn(uri: Uri) {
        val origin = SignIn.normalize(uri.toString()) ?: return
        if (askingSignIn || isFinishing) return
        askingSignIn = true
        android.app.AlertDialog.Builder(this)
            .setTitle("Sign in at ${uri.host}?")
            .setMessage("Neon is sending you to $origin to sign in.\n\nUse it only if it is the sign-in page (Authelia) of your own Neon at $baseHost. You can change it later in Settings > Change Neon server.")
            .setPositiveButton("Use it") { _, _ ->
                GatewaySettings(this).signInUrl = origin
                signInHost = SignIn.host(origin)
                errorShowing = false; hideOffline()
                webView.loadUrl(base) // starts the sign-in again, now allowed to stay in the app
            }
            .setNeutralButton("Open in browser") { _, _ -> startActivity(Intent(Intent.ACTION_VIEW, uri)) }
            .setNegativeButton("Cancel") { _, _ ->
                errorShowing = true
                showOffline("Neon needs you to sign in at $origin. Tap Retry to be asked again, or Settings to change the Neon server.")
            }
            .setOnDismissListener { askingSignIn = false }
            .show()
    }

    /** Text chat needs Neon's web address and its sign-in server, but does not need a paired phone gateway. */
    private fun showAddressSetup(settings: GatewaySettings) {
        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(32, 48, 32, 32)
            setBackgroundColor(0xFF0E1118.toInt())
        }
        fun label(t: String, size: Float = 14f, color: Int = 0xFF9AA3BD.toInt()) = TextView(this).apply { text = t; textSize = size; setTextColor(color) }
        panel.addView(label("Open Neon", 24f, 0xFFEEF1F9.toInt()))
        panel.addView(label("Enter your Neon address to use text chat. You can pair the phone gateway later for voice and phone actions."))
        panel.addView(label("Neon address", 14f, 0xFFEEF1F9.toInt()).apply { setPadding(0, 24, 0, 0) })
        val address = EditText(this).apply {
            hint = "https://neon.example.com"
            inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine(true)
        }
        panel.addView(address)
        panel.addView(label("Sign-in server (Authelia)", 14f, 0xFFEEF1F9.toInt()).apply { setPadding(0, 16, 0, 0) })
        val signIn = EditText(this).apply {
            hint = "https://auth.example.com"
            inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine(true)
        }
        panel.addView(signIn)
        val note = label("Leave it empty and the app asks your Neon where it signs you in, then shows you before using it.")
        panel.addView(note)
        var checkedFor: String? = null // the Neon address whose sign-in server was looked up
        var found: String? = null      // what that lookup filled in
        lateinit var open: Button
        open = Button(this).apply {
            text = "Open text chat"
            setOnClickListener {
                val url = NetPolicy.normalizeBase(address.text.toString())
                if (url == null) { address.error = "Enter an HTTPS address, or a private LAN address"; return@setOnClickListener }
                val typed = signIn.text.toString().trim()
                // Look it up when the box is empty, or still holds what a lookup for a different Neon address filled in.
                if (checkedFor != url && (typed.isEmpty() || typed == found)) {
                    open.isEnabled = false
                    note.text = "Asking Neon where it signs you in…"
                    Thread {
                        val f = SignInProbe.find(url)
                        runOnUiThread {
                            if (isFinishing) return@runOnUiThread
                            checkedFor = url; found = f; open.isEnabled = true
                            signIn.setText(f ?: "")
                            note.text = if (f != null) "Neon signs you in at $f. If that is your own sign-in page, tap Open text chat. If not, correct it first."
                                else "Neon did not name another sign-in server. Leave it empty if you sign in on Neon's own address, or enter it. Tap Open text chat."
                        }
                    }.start()
                    return@setOnClickListener
                }
                val si = if (typed.isEmpty()) null else SignIn.normalize(typed)
                if (typed.isNotEmpty() && si == null) { signIn.error = "Enter the HTTPS address of your sign-in page, such as https://auth.example.com"; return@setOnClickListener }
                settings.shellUrl = url
                settings.signInUrl = si
                base = url
                recreate()
            }
        }
        panel.addView(open)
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
        audioDeviceCb?.let { runCatching { getSystemService(AudioManager::class.java).unregisterAudioDeviceCallback(it) } }
        audioDeviceCb = null
        stopPageTts()
        runCatching { pageTts?.shutdown() }
        pageTts = null; pageTtsReady = false
        if (downloadsWatched) runCatching { unregisterReceiver(downloadDone) }
        super.onDestroy()
        if (this::webView.isInitialized) webView.destroy()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        // Back does nothing here, on purpose (by request). The user presses it to close the keyboard; the system hides the keyboard before Back reaches the
        // activity, and a second press used to walk back through the tabs to the Home dashboard. Leave the app with the Home button or the recents screen.
    }
}
