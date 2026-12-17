package app.neon.phone.sheet

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import app.neon.phone.ui.Neon
import app.neon.phone.ui.SpriteView
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import app.neon.phone.core.Incoming
import app.neon.phone.core.Vad
import app.neon.phone.core.VoiceBridge
import app.neon.phone.core.VoiceMessages
import app.neon.phone.voice.VoiceSession
import app.neon.phone.net.AskBus
import app.neon.phone.net.ConnState
import java.util.Locale

class SheetController(private val ctx: Context, private val close: () -> Unit) {
    private val ui = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var listening = false
    private var pending = false
    private var askedAloud = false
    private var shown = false
    private var convo = true          // hands-free: after Neon speaks, listen again by itself, until you say stop, go quiet, or close the sheet
    private var emptyListens = 0
    private lateinit var handsfree: Button
    // screen sharing (like Google's "Share screen"): the screenshot Android hands the assistant is only sent when you tap the chip (or ask about "this screen")
    private var screenshot: Bitmap? = null
    private var sharedId: String? = null     // the gateway holds this screenshot; asks and spoken turns point at it until the sheet closes
    private var sharing = false
    private lateinit var shareChip: Button
    private var rootView: FrameLayout? = null
    private var picker: View? = null
    // spoken questions go to the gateway (whisper) and the reply comes back spoken in the ElevenLabs voice; the phone's own recogniser and voice are the fallback
    private var recorder: Recorder? = null
    private var player: Player? = null
    @Volatile private var voiceTurn: AskBus.Turn? = null
    private var gwSpeech = false        // the gateway is sending speech audio for this turn
    private var gwSpeechFailed = false
    private var answerDone = false
    private var playbackDone = true
    private val answer = StringBuilder()

    private lateinit var status: TextView
    private lateinit var you: TextView
    private lateinit var reply: TextView
    private lateinit var input: EditText
    private lateinit var mic: Button
    private lateinit var send: Button

    private fun dp(v: Int) = (v * ctx.resources.displayMetrics.density).toInt()

    fun createView(): View {
        convo = ctx.getSharedPreferences("sheet", Context.MODE_PRIVATE).getBoolean("convo", true)
        tts = TextToSpeech(ctx) { code ->
            ttsReady = code == TextToSpeech.SUCCESS
            if (ttsReady) {
                tts?.language = Locale.getDefault()
                tts?.setOnUtteranceProgressListener(object : android.speech.tts.UtteranceProgressListener() {
                    override fun onStart(id: String?) { ui.post { status.text = "Speaking…" } }
                    override fun onDone(id: String?) { ui.post { afterSpeech() } }
                    @Deprecated("Deprecated in Java")
                    override fun onError(id: String?) { ui.post { afterSpeech() } }
                })
            }
        }

        val root = FrameLayout(ctx).apply {
            setBackgroundColor(Color.parseColor("#88000000"))
            keepScreenOn = true // a conversation should not dim the screen
            setOnClickListener { close() }
        }
        val panel = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(14), dp(18), dp(18))
            background = Neon.edged(ctx, Neon.PANEL, 22, topOnly = true) // cyan to violet to magenta edge, like the shell's panels
            setOnClickListener { }
        }
        val header = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        val face = SpriteView(ctx, 46) // Neon's face follows what the status line says: listening, thinking, speaking, done, error
        header.addView(face)
        header.addView(TextView(ctx).apply { text = "Neon"; textSize = 20f; setTypeface(null, Typeface.BOLD); setTextColor(Neon.INK); setPadding(dp(8), 0, 0, 0) })
        status = TextView(ctx).apply { textSize = 13f; setTextColor(Neon.MUTED); gravity = Gravity.END; setPadding(dp(10), 0, dp(10), 0) }
        status.addTextChangedListener(object : android.text.TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun afterTextChanged(e: android.text.Editable?) { face.setState(Neon.stateFor(e)) }
        })
        header.addView(status, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        handsfree = Button(ctx).apply { textSize = 11f; Neon.styleButton(this); setOnClickListener { setConvo(!convo) } }
        header.addView(handsfree)
        handsfree.text = if (convo) "Hands-free: on" else "Hands-free: off" // (setConvo would touch views that do not exist yet)
        header.addView(Button(ctx).apply { text = "✕"; Neon.styleButton(this); setOnClickListener { close() } }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = dp(6) })
        panel.addView(header)

        you = TextView(ctx).apply { textSize = 14f; setTextColor(Neon.MUTED); setTypeface(null, Typeface.ITALIC); setPadding(0, dp(8), 0, dp(6)) }
        panel.addView(you)
        reply = TextView(ctx).apply { textSize = 18f; setTextColor(Neon.INK); setTextIsSelectable(true) }
        val scroll = object : ScrollView(ctx) {
            override fun onMeasure(w: Int, h: Int) = super.onMeasure(w, MeasureSpec.makeMeasureSpec(dp(260), MeasureSpec.AT_MOST))
        }
        scroll.addView(reply)
        panel.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        shareChip = Button(ctx).apply { textSize = 12f; Neon.styleButton(this); visibility = View.GONE; setOnClickListener { openPicker() } }
        panel.addView(shareChip, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8) })
        val row = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL; setPadding(0, dp(12), 0, 0) }
        input = EditText(ctx).apply {
            hint = "Say it, or type here"; setHintTextColor(Neon.MUTED); setTextColor(Neon.INK)
            background = Neon.pill(ctx, Neon.PANEL2, Neon.LINE, 16); setPadding(dp(14), dp(10), dp(14), dp(10))
            isSingleLine = true; imeOptions = EditorInfo.IME_ACTION_SEND
            setOnEditorActionListener { _, id, _ -> if (id == EditorInfo.IME_ACTION_SEND) { submit(text.toString(), false); true } else false }
        }
        row.addView(input, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        mic = Button(ctx).apply { text = "🎤"; Neon.styleButton(this); setOnClickListener { if (!listening) startListening() else if (recorder != null) finishCaptureNow() else stopListening() } }
        send = Button(ctx).apply { text = "➤"; Neon.styleButton(this, primary = true); setOnClickListener { submit(input.text.toString(), false) } }
        val gap = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = dp(8) }
        row.addView(mic, gap); row.addView(send, gap)
        panel.addView(row)

        root.addView(panel, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))
        rootView = root
        return root
    }

    fun show() {
        VoiceSession.sheetOpened() // the microphone is the sheet's now: the page's conversation mode ends and cannot start until the sheet closes
        shown = true
        emptyListens = 0
        pending = false; answer.clear(); you.text = ""; reply.text = ""; input.setText("")
        closePicker(); sharedId = null; sharing = false; updateChip()
        status.text = if (AskBus.connected) "" else "Not connected to the gateway" + ConnState.hint.let { if (it.isEmpty()) "" else ". $it" }
        ui.postDelayed({ if (shown) startListening(auto = true) }, 250)
    }

    /** Android's screenshot of whatever was on screen when the assistant was called (null when the app showing it blocks screenshots). */
    fun onScreenshot(shot: Bitmap?) {
        screenshot = shot; sharedId = null; sharing = false
        if (this::shareChip.isInitialized) updateChip()
    }

    private fun updateChip() {
        shareChip.visibility = if (screenshot != null) View.VISIBLE else View.GONE
        shareChip.text = when { sharing -> "📷 Sharing…"; sharedId != null -> "📷 Selection shared · tap to change"; else -> "📷 Share part of screen" }
        shareChip.isEnabled = !sharing
    }

    /** Shows the screenshot full screen so the user can drag a box over the part to share; nothing outside the box is sent. */
    private fun openPicker() {
        val shot = screenshot ?: return
        val root = rootView ?: return
        if (sharing || picker != null) return
        val layer = FrameLayout(ctx).apply { setBackgroundColor(Color.BLACK); isClickable = true }
        layer.addView(RegionPicker(ctx, shot, { crop -> closePicker(); shareRegion(crop) }, { hint.text = "Drag a bigger box over the part to share" }),
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        hint = TextView(ctx).apply { text = "Drag over the part of the screen to share"; textSize = 16f; setTextColor(Neon.INK); gravity = Gravity.CENTER; setPadding(dp(16), dp(36), dp(16), dp(10)) }
        layer.addView(hint, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP))
        val bar = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER; setPadding(dp(16), dp(10), dp(16), dp(24)) }
        bar.addView(Button(ctx).apply { text = "Cancel"; Neon.styleButton(this); setOnClickListener { closePicker() } })
        if (sharedId != null) bar.addView(Button(ctx).apply { text = "Stop sharing"; Neon.styleButton(this); setOnClickListener { closePicker(); sharedId = null; updateChip(); status.text = "Screen no longer shared" } },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = dp(12) })
        layer.addView(bar, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))
        root.addView(layer, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        picker = layer
    }

    private lateinit var hint: TextView

    private fun closePicker() { picker?.let { rootView?.removeView(it) }; picker = null }

    /** Crops, scales and sends the chosen box off the main thread; the gateway's image id is kept for this question and the follow-ups. */
    private fun shareRegion(crop: IntArray) {
        val shot = screenshot ?: return
        if (!AskBus.connected) { status.text = "Not connected to the gateway"; return }
        sharing = true; updateChip(); status.text = "Sharing the selection…"
        Thread {
            val id = runCatching { AskBus.shareImage(ScreenCapture.toJpeg(shot, crop)) }.getOrNull()
            ui.post {
                sharing = false
                if (shot === screenshot) sharedId = id
                updateChip()
                if (id == null) status.text = "Couldn't share the selection"
                else { status.text = "Shared. Ask about it."; if (convo && shown && !pending && !listening) startListening(auto = true) }
            }
        }.start()
    }

    fun dismiss() {
        VoiceSession.sheetClosed()
        shown = false
        closePicker(); screenshot = null; sharedId = null; sharing = false
        if (this::shareChip.isInitialized) updateChip()
        stopSpeaking(); releaseRecognizer(); ui.removeCallbacksAndMessages(null)
    }

    fun destroy() {
        stopSpeaking(); releaseRecognizer(); tts?.shutdown(); tts = null
    }

    private val listener = object : RecognitionListener {
        override fun onReadyForSpeech(params: android.os.Bundle?) { status.text = "Listening…" }
        override fun onBeginningOfSpeech() {}
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() { status.text = "…" }
        override fun onPartialResults(partialResults: android.os.Bundle?) {
            partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.let { input.setText(it); input.setSelection(it.length) }
        }
        override fun onResults(results: android.os.Bundle?) {
            setListening(false)
            val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
            if (text.isBlank()) { status.text = "Didn't catch that. Tap 🎤 to try again."; return }
            emptyListens = 0
            if (VoiceBridge.isStopPhrase(text)) { // "stop", "goodbye", "that's all": end the conversation
                setConvo(false); status.text = "Done"; ui.postDelayed({ close() }, 500); return
            }
            submit(text, true)
        }
        override fun onError(error: Int) {
            setListening(false)
            if ((error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) && convo && shown && !pending && emptyListens < 1) {
                emptyListens++; ui.postDelayed({ if (convo && shown && !pending && !listening) startListening() }, 300); return // one quiet retry, then wait for a tap
            }
            emptyListens = 0
            status.text = when (error) {
                SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "Didn't catch that. Tap 🎤 to try again."
                SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Allow the microphone in the Phone Assistant app."
                SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "Speech recognition needs a connection."
                else -> "Speech recognition error ($error). You can type instead."
            }
        }
        override fun onEvent(eventType: Int, params: android.os.Bundle?) {}
    }

    private fun setListening(on: Boolean) { listening = on; mic.text = if (on) "⏹" else "🎤" }

    /** Header line plus, when there is one, the actionable detail under it (cleared again by the next question). */
    private fun say(m: VoiceMessages.Msg) { status.text = m.status; if (m.detail.isNotEmpty() && !pending) reply.text = m.detail }

    /** Set by [AssistActivity]: asks Android for the microphone. A voice-interaction session cannot, so it opens the settings screen that can. */
    var requestMic: (() -> Unit)? = null

    private var micPrompted = false // asked once already this session; only a tap on the mic asks again, so a denial cannot loop the prompt

    /** [auto]: the sheet opened by itself (not a tap on the mic), so ask at most once and never jump to another screen. */
    private fun askForMic(auto: Boolean) {
        val ask = requestMic
        if (auto && (micPrompted || ask == null)) { say(if (micPrompted) VoiceMessages.MIC_DENIED else VoiceMessages.MIC_NEEDED); return }
        say(VoiceMessages.MIC_NEEDED); micPrompted = true
        if (ask != null) ask() // if Android has stopped showing the prompt, the answer comes back at once as denied and [onMicResult] says where to switch it on
        else runCatching { ctx.startActivity(Intent(ctx, app.neon.phone.MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
    }

    /** The answer to [requestMic]. */
    fun onMicResult(granted: Boolean) {
        if (granted) { micPrompted = false; status.text = ""; reply.text = ""; if (shown) startListening(auto = true) } else say(VoiceMessages.MIC_DENIED)
    }

    private fun startListening(auto: Boolean = false) {
        if (pending) return
        if (ctx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) { askForMic(auto); return }
        if (AskBus.connected) { startVoiceCapture(); return }
        if (!SpeechRecognizer.isRecognitionAvailable(ctx)) { say(VoiceMessages.noRecognizer(AskBus.connected)); return }
        stopSpeaking()
        val r = recognizer ?: SpeechRecognizer.createSpeechRecognizer(ctx).also { it.setRecognitionListener(listener); recognizer = it }
        input.setText("")
        r.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, ctx.packageName))
        setListening(true); status.text = "Listening…"
    }

    private fun stopListening() { recorder?.stop(); recorder = null; voiceTurn = null; recognizer?.stopListening(); setListening(false) }

    private fun releaseRecognizer() { recorder?.stop(); recorder = null; voiceTurn = null; player?.stop(); player = null; runCatching { recognizer?.destroy() }; recognizer = null; if (this::mic.isInitialized) setListening(false) }

    private fun submit(raw: String, aloud: Boolean) {
        val text = raw.trim()
        if (text.isEmpty()) return
        if (pending) { status.text = "Still working on the last one."; return }
        stopListening(); stopSpeaking()
        pending = true; askedAloud = aloud
        answer.clear(); reply.text = ""; you.text = "You: $text" + if (sharedId != null) " 📷" else ""; input.setText(""); status.text = "Thinking…"
        beginTurn()
        val sent = AskBus.ask(text, speak = aloud || convo, image = sharedId) { ev -> ui.post { onTurnEvent(ev) } }
        if (!sent) {
            pending = false; status.text = "Not connected"
            reply.text = "I can't reach the gateway right now. Open the Phone Assistant app to check the connection."
        }
    }

    private fun onAnswer(a: Incoming.Answer) {
        if (!pending) return
        if (a.error != null) {
            pending = false
            status.text = if (a.error == "busy") "Still busy, try again in a moment" else "Something went wrong"
            if (answer.isEmpty()) reply.text = if (a.error == "busy") "" else a.error
            return
        }
        if (a.text.isNotEmpty()) { answer.append(a.text); reply.text = answer.toString() }
        if (a.done) {
            pending = false; answerDone = true; status.text = a.route?.let { "via $it" } ?: ""
            if (gwSpeech && !gwSpeechFailed) { if (playbackDone) afterSpeech() }   // the player calls afterSpeech when it has finished playing
            else if ((askedAloud || convo) && answer.isNotBlank() && ttsReady) speak(answer.toString()) else afterSpeech()
        } else if (a.route != null) status.text = "Working…"
    }

    private fun beginTurn() { gwSpeech = false; gwSpeechFailed = false; answerDone = false; playbackDone = true }

    /** Everything the gateway sends back for one turn, typed or spoken. */
    private fun onTurnEvent(ev: Incoming) {
        when (ev) {
            is Incoming.EndOfSpeech -> onEndOfSpeech(ev)
            is Incoming.Transcript -> onTranscript(ev)
            is Incoming.Speech -> onSpeech(ev)
            is Incoming.Answer -> onAnswer(ev)
            else -> {}
        }
    }

    private fun onEndOfSpeech(eos: Incoming.EndOfSpeech) {
        val rec = recorder ?: return
        val turn = voiceTurn ?: return
        if (turn.id != eos.id) return
        rec.stop()
        onCaptureEnd(Vad.State.ENDED_SPEECH)
    }

    private fun onTranscript(t: Incoming.Transcript) {
        if (t.error != null) {
            pending = false; say(VoiceMessages.transcriptError(t.error)); return
        }
        if (t.text.isBlank()) { // nothing recognised: one quiet retry in a conversation, then wait for a tap
            pending = false
            if (convo && shown && emptyListens < 1) { emptyListens++; ui.postDelayed({ if (convo && shown && !pending && !listening) startListening() }, 300) }
            else { emptyListens = 0; status.text = "Didn't catch that. Tap 🎤 to try again." }
            return
        }
        emptyListens = 0
        you.text = "You: ${t.text}"
        if (VoiceBridge.isStopPhrase(t.text)) { // "stop", "goodbye", "that's all": end the conversation
            pending = false; setConvo(false); status.text = "Done"; ui.postDelayed({ close() }, 500); return
        }
        status.text = "Thinking…"
    }

    private fun onSpeech(sp: Incoming.Speech) {
        if (!pending && !answerDone) return
        if (sp.error != null) { gwSpeechFailed = true; player?.stop(); player = null; playbackDone = true; return }
        if (sp.pcm.isNotEmpty()) {
            gwSpeech = true
            val pl = player ?: Player(sp.rate) { ui.post { playbackDone = true; if (answerDone) afterSpeech() } }.also { player = it; playbackDone = false; status.text = "Speaking…" }
            pl.write(sp.pcm)
        }
        if (sp.done) player?.finish()
    }

    // ---- spoken question: record, send to the gateway as it is spoken, stop when you pause

    private fun startVoiceCapture() {
        stopSpeaking()
        input.setText(""); you.text = ""; reply.text = ""
        voiceTurn = null; beginTurn()
        val rec = Recorder(
            onFrame = { bytes ->
                val turn = voiceTurn ?: AskBus.voice { ev -> ui.post { onTurnEvent(ev) } }.also { voiceTurn = it }
                if (turn == null || !turn.send(Recorder.RATE, bytes, false)) { recorder?.stop(); ui.post { setListening(false); status.text = "Not connected" } }
            },
            onEnd = { state -> ui.post { onCaptureEnd(state) } },
            onFail = { why -> ui.post { recorder = null; voiceTurn?.cancel(); voiceTurn = null; setListening(false); say(VoiceMessages.micFailed(why)) } })
        recorder = rec; rec.start(); setListening(true); status.text = "Listening…"
    }

    /** The mic button while recording: you are done talking, so send what was said (or drop it if nothing was). */
    private fun finishCaptureNow() {
        val rec = recorder ?: return
        rec.stop()
        onCaptureEnd(if (voiceTurn != null) Vad.State.ENDED_SPEECH else Vad.State.ENDED_TIMEOUT)
    }

    private fun onCaptureEnd(state: Vad.State) {
        if (recorder == null) return
        setListening(false); recorder = null
        val turn = voiceTurn; voiceTurn = null
        if (turn == null || state == Vad.State.ENDED_TIMEOUT) { // never heard anything: wait quietly in a conversation, tell you otherwise
            turn?.cancel()
            if (convo && shown && emptyListens < 1) { emptyListens++; ui.postDelayed({ if (convo && shown && !pending && !listening) startListening() }, 300) }
            else { emptyListens = 0; status.text = "Didn't hear anything. Tap 🎤 to talk." }
            return
        }
        pending = true; askedAloud = true; answer.clear(); status.text = "…"
        if (!turn.send(Recorder.RATE, ByteArray(0), true, sharedId)) { pending = false; status.text = "Not connected" }
    }

    private fun speak(text: String) {
        if (!ttsReady) return
        val plain = text.replace(Regex("[*_`#>]"), "").replace(Regex("\\s+"), " ").trim()
        tts?.speak(plain, TextToSpeech.QUEUE_FLUSH, null, "neon-answer")
    }

    private fun stopSpeaking() { runCatching { tts?.stop() }; player?.stop(); player = null; playbackDone = true }

    private fun setConvo(on: Boolean) {
        convo = on
        ctx.getSharedPreferences("sheet", Context.MODE_PRIVATE).edit().putBoolean("convo", on).apply()
        if (this::handsfree.isInitialized) handsfree.text = if (on) "Hands-free: on" else "Hands-free: off"
        if (!on) { stopListening(); stopSpeaking() }
    }

    /** After Neon finishes speaking (or if it cannot speak), listen again; the pause keeps the microphone from hearing the tail of the answer. */
    private fun afterSpeech() {
        if (convo && shown && !pending) ui.postDelayed({ if (convo && shown && !pending && !listening) startListening() }, 450)
    }
}
