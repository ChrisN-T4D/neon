package app.neon.phone.core

import app.neon.phone.ui.Neon
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceMessagesTest {
    @Test fun gatewayWhisperFailureNamesTheCauseAndWhatToDo() {
        val m = VoiceMessages.transcriptError("speech recognition unavailable")
        assertTrue(m.detail.contains("Whisper"))
        assertTrue(m.detail.contains("type", ignoreCase = true))
        assertEquals("error", Neon.stateFor(m.status))
    }

    @Test fun busyAndBadAudioAreNotReportedAsAnOutage() {
        assertEquals("Still busy, try again in a moment", VoiceMessages.transcriptError("busy").status)
        assertTrue(VoiceMessages.transcriptError("bad audio").status.startsWith("Didn't get that audio"))
    }

    @Test fun noRecognizerSaysWhetherTheGatewayCouldHaveHelped() {
        assertTrue(VoiceMessages.noRecognizer(connected = false).detail.contains("gateway is not connected"))
        assertTrue(VoiceMessages.noRecognizer(connected = true).detail.contains("speech service"))
        assertEquals("error", Neon.stateFor(VoiceMessages.noRecognizer(false).status))
    }

    @Test fun microphoneProblemsTellYouWhereToFixThem() {
        assertTrue(VoiceMessages.MIC_DENIED.detail.contains("Permissions > Microphone"))
        assertTrue(VoiceMessages.micFailed("in use").detail.contains("another app", ignoreCase = true))
        for (m in listOf(VoiceMessages.MIC_NEEDED, VoiceMessages.MIC_DENIED, VoiceMessages.micFailed("x"))) assertEquals(m.status, "error", Neon.stateFor(m.status))
    }
}
