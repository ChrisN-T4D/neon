package app.neon.phone.core

import kotlin.math.max
import kotlin.math.sqrt

/**
 * Decides when you have finished speaking, from one loudness reading per audio frame (no Android classes, so it is unit-tested).
 * It learns the room's background level while waiting, calls speech started when a frame is clearly louder than that, and calls it
 * ended after [endSilenceMs] of quiet. Gives up if nothing is said for [maxWaitMs], and cuts a very long utterance at [maxSpeechMs].
 */
class Vad(
    private val frameMs: Int = 100,
    private val startMult: Double = 3.0,
    private val minStartRms: Double = 450.0,
    private val endSilenceMs: Int = 1000,
    private val maxWaitMs: Int = 7000,
    private val maxSpeechMs: Int = 25000,
) {
    enum class State { WAITING, SPEAKING, ENDED_SPEECH, ENDED_TIMEOUT, ENDED_MAX }

    var state = State.WAITING; private set
    val speechStarted: Boolean get() = state == State.SPEAKING || state == State.ENDED_SPEECH || state == State.ENDED_MAX
    private var floor = -1.0
    private var waitedMs = 0
    private var speechMs = 0
    private var quietMs = 0

    fun reset() { state = State.WAITING; floor = -1.0; waitedMs = 0; speechMs = 0; quietMs = 0 }

    fun feed(rms: Double): State {
        if (state != State.WAITING && state != State.SPEAKING) return state
        if (state == State.WAITING) {
            floor = if (floor < 0) max(rms, 50.0) else max(floor * 0.9 + rms * 0.1, 50.0)
            if (rms > max(floor * startMult, minStartRms)) { state = State.SPEAKING; speechMs = frameMs; quietMs = 0; return state }
            waitedMs += frameMs
            if (waitedMs >= maxWaitMs) state = State.ENDED_TIMEOUT
            return state
        }
        speechMs += frameMs
        if (rms < max(floor * 2.0, minStartRms * 0.6)) quietMs += frameMs else quietMs = 0
        if (quietMs >= endSilenceMs) state = State.ENDED_SPEECH
        else if (speechMs >= maxSpeechMs) state = State.ENDED_MAX
        return state
    }

    companion object {
        /** Root mean square of the first [count] 16-bit samples (0.0 if there are none). */
        fun rms(pcm: ShortArray, count: Int): Double {
            if (count <= 0) return 0.0
            var sum = 0.0
            for (i in 0 until count) { val v = pcm[i].toDouble(); sum += v * v }
            return sqrt(sum / count)
        }
    }
}
