package app.neon.phone.voice

import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import android.Manifest
import android.content.pm.PackageManager
import app.neon.phone.core.Incoming
import app.neon.phone.core.Vad
import app.neon.phone.core.VoiceBridge
import app.neon.phone.core.VoiceBridge.State
import app.neon.phone.core.VoiceMessages
import app.neon.phone.net.AskBus
import app.neon.phone.sheet.Player
import app.neon.phone.sheet.Recorder
import java.util.Locale
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.Executor

/**
 * Hands-free conversation mode that outlives any one screen: listen, send the question to the gateway as it is spoken, play the spoken reply,
 * listen again, until you say "stop", go quiet twice, or something takes the microphone. It is a process-wide singleton so the web page can drive it
 * through the NeonVoice bridge ([app.neon.phone.HomeActivity]) and it keeps going while the page navigates between workbenches;
 * [VoiceService] keeps the process in the foreground with a microphone notification while it runs.
 *
 * It uses the same pieces as the talk sheet (Recorder, Vad, AskBus, Player), but has no views of its own: it reports [State] and a 0-1 mic level
 * to [Listener]s (the page). The sheet and this session never hold the microphone together: opening the sheet ends the session
 * ([sheetOpened]) and the session will not start while the sheet is open, so the sheet's screenshot sharing is never disturbed.
 *
 * Everything here runs on the main thread (the bridge and the service hop to it); recorder, player and network callbacks post to it.
 */
object VoiceSession {
    enum class StartResult { STARTED, ALREADY_ACTIVE, NEEDS_MIC, SHEET_OPEN, NO_GATEWAY, IN_CALL, FAILED }

    fun interface Listener { fun onVoiceState(state: State, level: Double) }

    private const val TAG = "NeonVoice"
    private const val ERROR_SHOWN_MS = 3000L
    private const val SILENT_TURN_LIMIT_MS = 120_000L // no word at all from the gateway for this long ends a turn that would otherwise hang

    private val ui = Handler(Looper.getMainLooper())
    private val listeners = CopyOnWriteArraySet<Listener>()
    private lateinit var app: Context

    var state: State = State.IDLE; private set
    var level: Double = 0.0; private set
    val isActive: Boolean get() = active

    private var active = false
    var sessionId = 0; private set            // one number per conversation, so [VoiceService] can tell its own from a newer one
    private var sheetActive = false
    private var gen = 0                       // bumped whenever the session ends or a new listen starts, so late callbacks from the old one are ignored
    private var emptyListens = 0
    private var recorder: Recorder? = null
    private var capturing: Captured? = null
    private var turn: AskBus.Turn? = null     // the spoken turn that has been sent and is waiting for its answer
    private var player: Player? = null
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var pending = false
    private var gwSpeech = false
    private var gwSpeechFailed = false
    private var answerDone = false
    private var playbackDone = true
    private val answer = StringBuilder()
    private var focus: AudioFocusRequest? = null
    private var modeListener: Any? = null     // AudioManager.OnModeChangedListener (API 31+)

    private val errorClear = Runnable { if (state == State.ERROR && !active) setState(State.IDLE) }
    private val silentTurn = Runnable { if (active && pending) fail("the gateway stopped answering") }

    fun addListener(l: Listener) { listeners.add(l) }
    fun removeListener(l: Listener) { listeners.remove(l) }

    private fun push() { for (l in listeners) l.onVoiceState(state, level) }

    private fun setState(s: State, lvl: Double = 0.0) { state = s; level = lvl; push() }

    // ---- the page's three actions

    fun hasMic(ctx: Context) = ctx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    /**
     * Starts conversation mode. Needs the microphone permission already (the caller asks for it, see [StartResult.NEEDS_MIC]) and must be called
     * while the app is on screen (Android only lets a foreground app start a microphone service). Calling it while a session runs just re-sends the state.
     * The failures that are not "ask for the microphone" show as the error state for a moment.
     */
    fun start(context: Context): StartResult {
        app = context.applicationContext
        if (active) { push(); return StartResult.ALREADY_ACTIVE }
        if (sheetActive) return refuse(StartResult.SHEET_OPEN, "the talk sheet has the microphone")
        if (!hasMic(app)) return StartResult.NEEDS_MIC
        if (!AskBus.connected) return refuse(StartResult.NO_GATEWAY, "not connected to the gateway")
        val am = app.getSystemService(AudioManager::class.java)
        if (VoiceBridge.isCallAudioMode(am.mode)) return refuse(StartResult.IN_CALL, "a call is in progress")
        if (!takeFocus(am)) return refuse(StartResult.IN_CALL, "another app (a call?) holds the audio")
        try {
            app.startForegroundService(Intent(app, VoiceService::class.java))
        } catch (e: Exception) {
            giveFocus(am)
            return refuse(StartResult.FAILED, "could not start the foreground service: ${e.message}")
        }
        active = true; emptyListens = 0; ++gen; sessionId++
        ui.removeCallbacks(errorClear)
        tts = TextToSpeech(app) { code ->
            if (code == TextToSpeech.SUCCESS) {
                ttsReady = true
                tts?.language = Locale.getDefault()
                tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                    override fun onStart(id: String?) {}
                    override fun onDone(id: String?) { ui.post { if (active) afterSpeech() } }
                    @Deprecated("Deprecated in Java")
                    override fun onError(id: String?) { ui.post { if (active) afterSpeech() } }
                })
            }
        }
        watchCalls(am)
        listen()
        return StartResult.STARTED
    }

    /** Ends conversation mode and releases the microphone, the speaker and the service. Does nothing when it is not running. */
    fun stop(reason: String = "stopped", onlySession: Int = -1) {
        if (!active || (onlySession != -1 && onlySession != sessionId)) return
        Log.i(TAG, "stop: $reason")
        teardown()
        setState(State.IDLE)
    }

    /** The page asked for voice but it cannot happen (mic denied, no gateway...): show the error state for a moment. */
    fun reportError(why: String) {
        Log.w(TAG, "error: $why")
        if (active) fail(why) else { ui.removeCallbacks(errorClear); setState(State.ERROR); ui.postDelayed(errorClear, ERROR_SHOWN_MS) }
    }

    /** The talk sheet is up (it owns the microphone): end the session. */
    fun sheetOpened() { sheetActive = true; stop("the talk sheet opened") }

    fun sheetClosed() { sheetActive = false }

    private fun refuse(r: StartResult, why: String): StartResult { reportError(why); return r }

    // ---- the loop

    private fun listen() {
        if (!active || recorder != null) return
        val g = ++gen
        setState(State.LISTENING)
        val captured = Captured()
        capturing = captured
        recorder = Recorder(
            onFrame = { bytes ->
                val t = captured.turn ?: AskBus.voice { ev -> ui.post { if (active && gen == g) onTurnEvent(ev) } }.also { captured.turn = it }
                if (t == null || !t.send(Recorder.RATE, bytes, false)) ui.post { if (active && gen == g) fail("lost the connection to the gateway") }
            },
            onEnd = { st -> ui.post { if (active && gen == g) onCaptureEnd(st, captured.turn) } },
            onFail = { why -> ui.post { if (active && gen == g) { captured.turn?.cancel(); fail(VoiceMessages.micFailed(why).status) } } },
            onLevel = { rms -> ui.post { if (active && gen == g && state == State.LISTENING) { level = VoiceBridge.level(rms); push() } } },
        ).also { it.start() }
    }

    /** Written by the recorder thread (the first frame that carries speech opens the turn), read on the main thread after the recorder has ended. */
    private class Captured { @Volatile var turn: AskBus.Turn? = null }

    private fun onCaptureEnd(st: Vad.State, t: AskBus.Turn?) {
        if (recorder == null) return
        recorder = null; capturing = null
        if (t == null || st == Vad.State.ENDED_TIMEOUT) { t?.cancel(); heardNothing(); return }
        emptyListens = 0
        turn = t; pending = true; answer.clear(); beginTurn()
        setState(State.THINKING)
        touchWatchdog()
        if (!t.send(Recorder.RATE, ByteArray(0), true)) fail("not connected to the gateway")
    }

    /** One quiet retry (as in the talk sheet); a second silence means the conversation is over. */
    private fun heardNothing() {
        pending = false
        if (emptyListens < 1) { emptyListens++; val g = gen; ui.postDelayed({ if (active && gen == g) listen() }, 300) }
        else stop("nothing heard")
    }

    private fun beginTurn() { gwSpeech = false; gwSpeechFailed = false; answerDone = false; playbackDone = true }

    private fun touchWatchdog() { ui.removeCallbacks(silentTurn); if (pending) ui.postDelayed(silentTurn, SILENT_TURN_LIMIT_MS) }

    private fun onTurnEvent(ev: Incoming) {
        touchWatchdog()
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
        val t = capturing?.turn ?: return
        if (t.id != eos.id) return
        rec.stop()
        onCaptureEnd(Vad.State.ENDED_SPEECH, t)
    }

    private fun onTranscript(t: Incoming.Transcript) {
        if (t.error != null) { fail(VoiceMessages.transcriptError(t.error).status); return }
        if (t.text.isBlank()) { heardNothing(); return }
        emptyListens = 0
        if (VoiceBridge.isStopPhrase(t.text)) { stop("said stop"); return }
    }

    private fun onSpeech(sp: Incoming.Speech) {
        if (!pending && !answerDone) return
        if (sp.error != null) { gwSpeechFailed = true; player?.stop(); player = null; playbackDone = true; return }
        if (sp.pcm.isNotEmpty()) {
            gwSpeech = true
            val g = gen
            val pl = player ?: Player(sp.rate) { ui.post { if (active && gen == g) { playbackDone = true; if (answerDone) afterSpeech() } } }
                .also { player = it; playbackDone = false; setState(State.SPEAKING) }
            pl.write(sp.pcm)
        }
        if (sp.done) player?.finish()
    }

    private fun onAnswer(a: Incoming.Answer) {
        if (!pending) return
        if (a.error != null) { fail(if (a.error == "busy") "the assistant is busy" else a.error); return }
        if (a.text.isNotEmpty()) answer.append(a.text)
        if (!a.done) return
        pending = false; answerDone = true; ui.removeCallbacks(silentTurn)
        if (gwSpeech && !gwSpeechFailed) { if (playbackDone) afterSpeech() } // otherwise the player calls afterSpeech when it has drained
        else if (answer.isNotBlank() && ttsReady) speakWithPhoneVoice(answer.toString())
        else afterSpeech()
    }

    private fun speakWithPhoneVoice(text: String) {
        val plain = text.replace(Regex("[*_`#>]"), "").replace(Regex("\\s+"), " ").trim()
        setState(State.SPEAKING)
        tts?.speak(plain, TextToSpeech.QUEUE_FLUSH, null, "neon-voice")
    }

    /** The pause keeps the microphone from hearing the tail of the answer. */
    private fun afterSpeech() {
        if (!active || pending) return
        val g = gen
        ui.postDelayed({ if (active && gen == g && recorder == null) listen() }, 450)
    }

    // ---- ending: one place that lets go of everything

    private fun fail(why: String) {
        Log.w(TAG, "failed: $why")
        teardown()
        setState(State.ERROR)
        ui.postDelayed(errorClear, ERROR_SHOWN_MS)
    }

    private fun teardown() {
        active = false; ++gen
        ui.removeCallbacksAndMessages(null)
        recorder?.stop(); recorder = null; capturing = null
        turn?.cancel(); turn = null
        player?.stop(); player = null
        runCatching { tts?.stop(); tts?.shutdown() }; tts = null; ttsReady = false
        pending = false; playbackDone = true
        val am = app.getSystemService(AudioManager::class.java)
        unwatchCalls(am); giveFocus(am)
        runCatching { app.stopService(Intent(app, VoiceService::class.java)) }
    }

    // ---- calls and other apps taking the audio: end cleanly

    private fun takeFocus(am: AudioManager): Boolean {
        val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setOnAudioFocusChangeListener({ change ->
                if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) stop("audio focus lost")
            }, ui)
            .build()
        if (am.requestAudioFocus(req) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return false
        focus = req
        return true
    }

    private fun giveFocus(am: AudioManager) { focus?.let { runCatching { am.abandonAudioFocusRequest(it) } }; focus = null }

    private fun watchCalls(am: AudioManager) {
        if (Build.VERSION.SDK_INT < 31) return // older phones rely on the audio focus loss above
        val l = AudioManager.OnModeChangedListener { mode -> if (VoiceBridge.isCallAudioMode(mode)) stop("a call started") }
        modeListener = l
        am.addOnModeChangedListener(Executor { ui.post(it) }, l)
    }

    private fun unwatchCalls(am: AudioManager) {
        if (Build.VERSION.SDK_INT < 31) return
        (modeListener as? AudioManager.OnModeChangedListener)?.let { runCatching { am.removeOnModeChangedListener(it) } }
        modeListener = null
    }
}
