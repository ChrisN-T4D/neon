package app.neon.phone.net

import app.neon.phone.core.Incoming
import app.neon.phone.core.Wire
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * The assistant sheet's way to the gateway: sends an `ask` (typed) or a stream of `audio` frames (spoken) over the foreground service's
 * open socket and hands every reply frame for that turn (`transcript`, `answer`, `speech`) back to whoever asked.
 * Callbacks arrive on the network thread; the caller posts to its own thread.
 */
object AskBus {
    @Volatile private var sender: ((String) -> Boolean)? = null
    private val waiting = ConcurrentHashMap<String, (Incoming) -> Unit>()

    val connected: Boolean get() = sender != null

    fun attach(send: (String) -> Boolean) { sender = send }

    /** One ready-made frame (an approval `decision`) over the open socket. False if there is no connection or the socket refused it. */
    fun sendRaw(frame: String): Boolean = sender?.invoke(frame) ?: false

    /** The socket is gone: every turn still waiting gets a clear error instead of hanging. */
    fun detach() {
        sender = null
        val pending = waiting.entries.toList(); waiting.clear()
        for ((id, cb) in pending) cb(Incoming.Answer(id, "", null, true, "Lost the connection to the gateway"))
    }

    /** A typed question. Returns false if there is no connection right now (nothing was sent). */
    fun ask(text: String, speak: Boolean = false, image: String? = null, onEvent: (Incoming) -> Unit): Boolean {
        val send = sender ?: return false
        val id = UUID.randomUUID().toString()
        waiting[id] = onEvent
        if (!send(Wire.ask(id, text.take(4000), speak, image))) { waiting.remove(id); return false }
        return true
    }

    /** Shares a screenshot (JPEG) with the gateway as `image` frames; returns its id for later asks, or null if the socket refused any piece. */
    fun shareImage(jpeg: ByteArray): String? {
        val send = sender ?: return null
        val id = UUID.randomUUID().toString()
        for (f in Wire.imageFrames(id, "image/jpeg", jpeg)) if (!send(f)) return null
        return id
    }

    /** A spoken question: returns the turn, or null if there is no connection. Frames are sent with [Turn.send]. */
    fun voice(onEvent: (Incoming) -> Unit): Turn? {
        val send = sender ?: return null
        val id = UUID.randomUUID().toString()
        waiting[id] = onEvent
        return Turn(id, send)
    }

    class Turn(val id: String, private val send: (String) -> Boolean) {
        private var seq = 0
        private var closed = false
        /** Sends one piece of audio; false if the socket refused it (the connection is gone). */
        @Synchronized
        fun send(rate: Int, pcm: ByteArray, last: Boolean, image: String? = null): Boolean {
            if (closed) return true
            if (last) closed = true
            return send(Wire.audio(id, seq++, rate, pcm, last, image))
        }
        fun cancel() { waiting.remove(id) }
    }

    fun deliver(m: Incoming) {
        val id = when (m) {
            is Incoming.Answer -> m.id
            is Incoming.Transcript -> m.id
            is Incoming.Speech -> m.id
            is Incoming.EndOfSpeech -> m.id
            else -> return
        }
        val cb = waiting[id] ?: return
        // the turn is over when the text answer is done, an error ended it, or the transcript said nothing was heard
        if ((m is Incoming.Answer && m.done) || (m is Incoming.Transcript && (m.text.isEmpty() || m.error != null))) waiting.remove(id)
        cb(m)
    }
}
