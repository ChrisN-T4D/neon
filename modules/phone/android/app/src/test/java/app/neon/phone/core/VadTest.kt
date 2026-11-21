package app.neon.phone.core

import org.junit.Assert.*
import org.junit.Test

class VadTest {
    private fun run(vad: Vad, vararg frames: Pair<Double, Int>): Vad.State { var s = vad.state; for ((rms, n) in frames) repeat(n) { s = vad.feed(rms) }; return s }

    @Test fun waitsThroughQuietRoomThenHearsSpeechThenEndsAfterAPause() {
        val v = Vad()
        assertEquals(Vad.State.WAITING, run(v, 120.0 to 20))
        assertFalse(v.speechStarted)
        assertEquals(Vad.State.SPEAKING, run(v, 2000.0 to 1))
        assertTrue(v.speechStarted)
        assertEquals(Vad.State.SPEAKING, run(v, 1800.0 to 8, 100.0 to 9))     // 900 ms of quiet is not yet the end
        assertEquals(Vad.State.ENDED_SPEECH, run(v, 100.0 to 1))               // 1000 ms is
        assertEquals(Vad.State.ENDED_SPEECH, run(v, 5000.0 to 3))              // and it stays ended
    }

    @Test fun aLoudFrameInsideASentenceResetsTheSilenceClock() {
        val v = Vad(); run(v, 100.0 to 5, 2500.0 to 3, 100.0 to 9, 1500.0 to 1)
        assertEquals(Vad.State.SPEAKING, run(v, 100.0 to 9))
        assertEquals(Vad.State.ENDED_SPEECH, run(v, 100.0 to 1))
    }

    @Test fun giveUpIfNobodySpeaks() {
        val v = Vad(); assertEquals(Vad.State.WAITING, run(v, 90.0 to 69)); assertEquals(Vad.State.ENDED_TIMEOUT, run(v, 90.0 to 1)); assertFalse(v.speechStarted)
    }

    @Test fun aNoisyRoomRaisesTheBarSoNoiseAloneIsNotSpeech() {
        val v = Vad(); assertEquals(Vad.State.WAITING, run(v, 400.0 to 30))      // steady 400 is below the 450 minimum and is the floor
        assertEquals(Vad.State.WAITING, run(v, 600.0 to 3))                       // not 3x the learned floor, not enough
        assertEquals(Vad.State.SPEAKING, run(v, 2400.0 to 1))
    }

    @Test fun veryLongSpeechIsCut() {
        val v = Vad(); run(v, 100.0 to 3, 3000.0 to 1)
        assertEquals(Vad.State.SPEAKING, run(v, 3000.0 to 248)); assertEquals(Vad.State.ENDED_MAX, run(v, 3000.0 to 1))
    }

    @Test fun rmsOfSamples() {
        assertEquals(0.0, Vad.rms(shortArrayOf(), 0), 0.0)
        assertEquals(100.0, Vad.rms(shortArrayOf(100, -100, 100, -100), 4), 1e-9)
        assertEquals(100.0, Vad.rms(shortArrayOf(100, -100, 9999), 2), 1e-9)       // only the first count samples
    }
}
