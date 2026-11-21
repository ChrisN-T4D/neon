package app.neon.phone.core

/**
 * What the talk sheet tells you when voice input does not work. [status] is the short line in the header (its wording picks Neon's face,
 * see Neon.stateFor); [detail] says what is actually wrong and what to do about it, shown under it. Pure, so it is unit tested.
 */
object VoiceMessages {
    data class Msg(val status: String, val detail: String = "")

    val MIC_NEEDED = Msg("Allow the microphone in the Phone Assistant app (once).", "Neon needs the microphone to hear you. Tap Allow on the Android prompt; if no prompt appears, open Android Settings > Apps > Neon > Permissions > Microphone.")
    val MIC_DENIED = Msg("Allow the microphone in the Phone Assistant app.", "Microphone access was denied, so voice input is off. Open Android Settings > Apps > Neon > Permissions > Microphone and choose Allow, or type instead.")

    /** The gateway's `transcript.error`. */
    fun transcriptError(error: String): Msg = when (error) {
        "busy" -> Msg("Still busy, try again in a moment")
        "bad audio" -> Msg("Didn't get that audio. Tap 🎤 to try again.")
        else -> Msg(
            "Speech recognition isn't available right now.",
            "The gateway could not reach its speech server (Whisper). You can type meanwhile; tap 🎤 to retry once the server is back.",
        )
    }

    /** No gateway, so the phone's own recogniser would have to do it, and the phone has none (Google speech service missing or disabled). */
    fun noRecognizer(connected: Boolean): Msg =
        if (connected) Msg("No speech recognizer on this phone.", "Install or enable the Google app's speech service, or type.")
        else Msg(
            "No speech recognizer on this phone.",
            "The gateway is not connected (Whisper needs it) and this phone has no speech service of its own (the Google app's voice typing is missing or disabled). Reconnect in Neon's settings (the gear on the home screen), or type.",
        )

    /** The microphone could not be opened or read ([why] comes from [Recorder]'s failure). */
    fun micFailed(why: String): Msg = Msg("Microphone isn't available: $why.", "Another app may be using the microphone (a call or a recorder). Close it and tap 🎤 again, or type.")
}
