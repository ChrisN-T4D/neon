package app.neon.phone.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class NeonStateTest {
    @Test fun statusLineChoosesTheFace() {
        val cases = mapOf(
            "" to "idle", "via claude" to "idle", "Listening…" to "listening", "Speaking…" to "speaking", "Done" to "done",
            "Thinking…" to "thinking", "…" to "thinking", "Working…" to "thinking", "Still working on the last one." to "thinking",
            "Not connected" to "error", "Not connected to the gateway" to "error", "Something went wrong" to "error",
            "Speech recognition isn't available. Type instead." to "error", "No speech recognizer on this phone. You can type." to "error",
            "Allow the microphone in the Phone Assistant app (once)." to "error",
            "Didn't catch that. Tap 🎤 to try again." to "idle", "Still busy, try again in a moment" to "thinking",
        )
        for ((text, face) in cases) assertEquals(text, face, Neon.stateFor(text))
        assertEquals("idle", Neon.stateFor(null))
    }
}
