package app.neon.phone.core

import java.util.Locale

/**
 * The contract between the page and the native conversation mode (the "Dome voice" card): the page calls NeonVoice.start() / stop(),
 * the app calls window.neonVoiceState(state, level). No Android classes, so it is unit tested.
 */
object VoiceBridge {
    /** The only states the page ever sees. */
    enum class State(val wire: String) { IDLE("idle"), LISTENING("listening"), THINKING("thinking"), SPEAKING("speaking"), ERROR("error") }

    /** Spoken phrases that end a conversation (also used by the talk sheet): "stop", "goodbye", "that's all". */
    private val STOP_WORDS = Regex("^(stop|goodbye|good bye|bye|that'?s all|that is all|never ?mind|cancel|thanks,? that'?s all)( .*)?$")

    fun isStopPhrase(text: String): Boolean = STOP_WORDS.matches(text.trim().trimEnd('.', '!', '?', ',').lowercase())

    /** A 16-bit microphone loudness (RMS, 0 to 32767) as the page's 0 to 1 level. Speech sits around 500-6000; the square root lifts quiet talk so the dome visibly moves. */
    fun level(rms: Double): Double {
        if (rms.isNaN() || rms <= 0.0) return 0.0
        return Math.sqrt((rms / FULL_SCALE_RMS).coerceIn(0.0, 1.0))
    }

    /** The JavaScript the app runs in the page: calls neonVoiceState only if the page defined it, and never throws into the page. */
    fun stateScript(state: State, level: Double): String {
        val l = if (level.isNaN()) 0.0 else level.coerceIn(0.0, 1.0)
        val num = String.format(Locale.US, "%.2f", l)
        return "try{if(typeof window.neonVoiceState==='function')window.neonVoiceState('" + state.wire + "'," + num + ")}catch(e){}"
    }

    /** AudioManager.MODE_RINGTONE (1), MODE_IN_CALL (2), MODE_IN_COMMUNICATION (3, a VoIP call), MODE_CALL_SCREENING (4): someone else is using the microphone for a call. */
    fun isCallAudioMode(mode: Int): Boolean = mode in 1..4

    private const val FULL_SCALE_RMS = 8000.0
}
