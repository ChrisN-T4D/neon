package app.neon.phone.sheet

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import app.neon.phone.core.Vad
import java.util.ArrayDeque

/**
 * Records one spoken question from the microphone (16 kHz mono 16-bit) in 100 ms frames. It sends nothing until [Vad] hears speech
 * (plus 300 ms from just before, so the first word is not clipped), then every frame until you stop talking. Runs on its own thread;
 * [onFrame], [onEnd] and [onLevel] (the loudness of every frame, for a level meter) are called from it. [stop] ends it at once without calling [onEnd].
 */
class Recorder(private val onFrame: (ByteArray) -> Unit, private val onEnd: (Vad.State) -> Unit, private val onFail: (String) -> Unit = {}, private val onLevel: (Double) -> Unit = {}) {
    @Volatile private var stopped = false
    private var thread: Thread? = null

    @SuppressLint("MissingPermission") // the caller checks RECORD_AUDIO first
    fun start() {
        thread = Thread({
            val frameSamples = RATE / 10
            val minBuf = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
            val rec = try {
                AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(minBuf, frameSamples * 8))
            } catch (e: Exception) { onFail(e.message ?: e.javaClass.simpleName); return@Thread } // a failure to open is not "heard nothing"
            if (rec.state != AudioRecord.STATE_INITIALIZED) { rec.release(); onFail("the microphone could not be opened"); return@Thread }
            val vad = Vad(frameMs = 100)
            val preroll = ArrayDeque<ByteArray>()
            val buf = ShortArray(frameSamples)
            var end: Vad.State? = null
            var failed: String? = null
            try {
                rec.startRecording()
                if (rec.recordingState != AudioRecord.RECORDSTATE_RECORDING) failed = "the microphone is in use by another app"
                while (!stopped && end == null && failed == null) {
                    var got = 0
                    while (got < frameSamples && !stopped) { val n = rec.read(buf, got, frameSamples - got); if (n < 0) { failed = "microphone read error $n"; break }; if (n == 0) break; got += n }
                    if (stopped || failed != null) break
                    if (got < frameSamples) { end = Vad.State.ENDED_TIMEOUT; break }
                    val bytes = ByteArray(frameSamples * 2)
                    for (i in 0 until frameSamples) { bytes[2 * i] = (buf[i].toInt() and 0xFF).toByte(); bytes[2 * i + 1] = (buf[i].toInt() shr 8).toByte() }
                    val before = vad.speechStarted
                    val rms = Vad.rms(buf, frameSamples)
                    onLevel(rms)
                    val s = vad.feed(rms)
                    if (!before && vad.speechStarted) { while (preroll.isNotEmpty()) onFrame(preroll.poll()!!); onFrame(bytes) }
                    else if (before) onFrame(bytes)
                    else { preroll.add(bytes); while (preroll.size > 3) preroll.poll() }
                    if (s != Vad.State.WAITING && s != Vad.State.SPEAKING) end = s
                }
            } finally { runCatching { rec.stop() }; rec.release() }
            if (stopped) return@Thread
            failed?.let { onFail(it); return@Thread }
            end?.let { onEnd(it) }
        }, "neon-recorder").also { it.isDaemon = true; it.start() }
    }

    fun stop() { stopped = true }

    companion object { const val RATE = 16000 }
}
