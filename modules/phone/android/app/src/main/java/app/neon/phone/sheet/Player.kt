package app.neon.phone.sheet

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import java.util.concurrent.LinkedBlockingQueue

/**
 * Plays the spoken reply as it arrives (16-bit mono PCM chunks from the gateway). Playback starts once a little is buffered, so a slow
 * network does not make it stutter. After [finish], [onDrained] is called when everything has actually been played (not just queued).
 */
class Player(private val rate: Int, private val onDrained: () -> Unit) {
    private val queue = LinkedBlockingQueue<ByteArray>()
    private val END = ByteArray(0)
    @Volatile private var stopped = false
    private val worker = Thread({ run() }, "neon-player").also { it.isDaemon = true; it.start() }

    fun write(pcm: ByteArray) { if (!stopped && pcm.isNotEmpty()) queue.add(pcm) }
    fun finish() { if (!stopped) queue.add(END) }
    fun stop() { stopped = true; queue.clear(); queue.add(END) }

    private fun run() {
        val minBuf = AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val track = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setAudioFormat(AudioFormat.Builder().setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
            .setBufferSizeInBytes(maxOf(minBuf, rate)) // about half a second
            .setTransferMode(AudioTrack.MODE_STREAM).build()
        var written = 0L; var started = false; var ended = false
        val prebuffer = rate / 4 * 2 // 250 ms of audio before the first sound
        try {
            while (!stopped) {
                val chunk = queue.take()
                if (chunk === END || chunk.isEmpty()) { ended = true; break }
                var off = 0
                while (off < chunk.size && !stopped) { val n = track.write(chunk, off, chunk.size - off); if (n <= 0) break; off += n; written += n }
                if (!started && written >= prebuffer) { track.play(); started = true }
            }
            if (stopped) return
            if (ended && !started && written > 0) { track.play(); started = true }
            val totalFrames = written / 2
            var waited = 0
            while (!stopped && started && track.playbackHeadPosition < totalFrames && waited < 60_000) { Thread.sleep(40); waited += 40 }
        } finally { runCatching { track.stop() }; track.release() }
        if (!stopped) onDrained()
    }
}
