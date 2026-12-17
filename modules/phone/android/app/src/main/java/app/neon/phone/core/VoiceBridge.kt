package app.neon.phone.core

import java.util.Locale

/**
 * The contract between the page and the native conversation mode (the "Dome voice" card): the page calls NeonVoice.start() / stop(),
 * the app calls window.neonVoiceState(state, level). No Android classes, so it is unit tested.
 */
object VoiceBridge {
    /** The only states the page ever sees. */
    enum class State(val wire: String) { IDLE("idle"), LISTENING("listening"), THINKING("thinking"), SPEAKING("speaking"), ERROR("error") }

    /** Audio output route reported to the page's Voice settings ("headphones" or "speaker"). */
    enum class OutputRoute(val wire: String) { HEADPHONES("headphones"), SPEAKER("speaker") }

    /**
     * Android AudioDeviceInfo.TYPE_* values that represent private/headphone audio output:
     * wired headset (3), wired headphones (4), Bluetooth SCO (7) and A2DP (8), USB audio device (11) and headset (22),
     * hearing aid (23), and BLE headset (26). Built-in speakers/earpiece and BLE speakers stay SPEAKER.
     */
    private val HEADPHONE_DEVICE_TYPES = setOf(3, 4, 7, 8, 11, 22, 23, 26)

    fun outputRouteForDeviceTypes(types: Iterable<Int>): OutputRoute =
        if (types.any { it in HEADPHONE_DEVICE_TYPES }) OutputRoute.HEADPHONES else OutputRoute.SPEAKER

    /** The JavaScript the app runs when audio output devices change: calls neonVoiceOutputRoute only if defined, never throws. */
    fun outputRouteScript(route: OutputRoute): String =
        "try{if(typeof window.neonVoiceOutputRoute==='function')window.neonVoiceOutputRoute('" + route.wire + "')}catch(e){}"

    /** Clamps page-requested fallback TTS speech rate to the same 0.75..1.5 range the web speaker uses. */
    fun clampSpeechRate(speed: Float): Float =
        if (speed.isNaN() || speed.isInfinite()) 1.0f else speed.coerceIn(0.75f, 1.5f)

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
