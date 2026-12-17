package app.neon.phone.core

import org.json.JSONArray
import org.json.JSONObject

/** Messages the gateway can send (docs/PROTOCOL.md section 3). Unknown types are ignored, never fatal. */
sealed interface Incoming {
    data class Challenge(val nonce: String) : Incoming
    data class Ready(val t: Long) : Incoming
    data class Ping(val t: Long) : Incoming
    data class Call(
        val id: String, val tool: String, val args: JSONObject, val tier: String,
        val deadlineMs: Long, val agent: String, val summary: String,
    ) : Incoming
    /** A streamed piece of the reply to an `ask` (docs/PROTOCOL.md). The first has empty text and the route label; the last has done=true. */
    data class Answer(val id: String, val text: String, val route: String?, val done: Boolean, val error: String?) : Incoming
    /** What the gateway heard for a spoken question (empty text = nothing recognised). */
    data class Transcript(val id: String, val text: String, val error: String?) : Incoming
    /** Semantic end-of-speech detected by the gateway while streaming audio: stop recording early. */
    data class EndOfSpeech(val id: String) : Incoming
    /** A piece of the spoken reply (16-bit mono PCM at [rate]); done closes it; error means read the answer text yourself. */
    class Speech(val id: String, val rate: Int, val pcm: ByteArray, val done: Boolean, val error: String?) : Incoming
    /** One of the shell's approval cards, to show as a notification (docs/PROTOCOL.md, "Approval cards on the phone"). */
    data class Approval(val card: ApprovalCard) : Incoming
    /** The card was answered elsewhere or expired: take its notification and open card down. */
    data class ApprovalCancel(val askId: String) : Incoming
    /** What became of a `decision` this phone sent; `ok = false` means the answer did not go through. */
    data class DecisionResult(val askId: String, val ok: Boolean, val outcome: String?, val error: String?) : Incoming
    data class Bye(val reason: String) : Incoming
    data class Unknown(val type: String?) : Incoming
}

object Wire {
    const val VERSION = 1
    const val MAX_FRAME_BYTES = 262_144

    fun parse(text: String): Incoming {
        if (text.length > MAX_FRAME_BYTES) return Incoming.Unknown("oversize")
        val o = try { JSONObject(text) } catch (e: Exception) { return Incoming.Unknown(null) }
        return when (val type = o.optString("type", "")) {
            "challenge" -> o.optString("nonce").takeIf { it.isNotEmpty() }?.let { Incoming.Challenge(it) } ?: Incoming.Unknown(type)
            "ready" -> Incoming.Ready(o.optLong("t"))
            "ping" -> Incoming.Ping(o.optLong("t"))
            "bye" -> Incoming.Bye(o.optString("reason"))
            "transcript" -> o.optString("id").takeIf { it.isNotEmpty() }?.let { Incoming.Transcript(it, o.optString("text"), o.optString("error").ifEmpty { null }) } ?: Incoming.Unknown(type)
            "end_of_speech" -> o.optString("id").takeIf { it.isNotEmpty() }?.let { Incoming.EndOfSpeech(it) } ?: Incoming.Unknown(type)
            "speech" -> o.optString("id").takeIf { it.isNotEmpty() }?.let {
                val pcm = runCatching { java.util.Base64.getDecoder().decode(o.optString("data")) }.getOrDefault(ByteArray(0))
                Incoming.Speech(it, o.optInt("rate", 24000), pcm, o.optBoolean("done"), o.optString("error").ifEmpty { null })
            } ?: Incoming.Unknown(type)
            "answer" -> o.optString("id").takeIf { it.isNotEmpty() }?.let {
                Incoming.Answer(it, o.optString("text"), o.optString("route").ifEmpty { null }, o.optBoolean("done"), o.optString("error").ifEmpty { null })
            } ?: Incoming.Unknown(type)
            "approval" -> parseApproval(o) ?: Incoming.Unknown(type)
            "approval_cancel" -> (o.opt("askId") as? String)?.takeIf { Approvals.validId(it) }?.let { Incoming.ApprovalCancel(it) } ?: Incoming.Unknown(type)
            "decision_result" -> (o.opt("askId") as? String)?.takeIf { Approvals.validId(it) }?.let {
                Incoming.DecisionResult(it, o.optBoolean("ok"), o.optString("outcome").ifEmpty { null }, o.optString("error").ifEmpty { null })
            } ?: Incoming.Unknown(type)
            "call" -> {
                val id = o.optString("id")
                val tool = o.optString("tool")
                if (id.isEmpty() || tool.isEmpty()) Incoming.Unknown(type)
                else Incoming.Call(
                    id, tool, o.optJSONObject("args") ?: JSONObject(), o.optString("tier", "confirm"),
                    o.optLong("deadline_ms", 15_000), o.optString("agent"), o.optString("summary"),
                )
            }
            else -> Incoming.Unknown(type.ifEmpty { null })
        }
    }

    /** A card needs a valid id and a question; the lists and lengths are capped, an unknown mode is a details card, the time left is clamped. */
    private fun parseApproval(o: JSONObject): Incoming.Approval? {
        val id = (o.opt("askId") as? String)?.takeIf { Approvals.validId(it) } ?: return null
        val question = (o.opt("question") as? String)?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val details = o.optJSONArray("details")?.let { a -> (0 until a.length()).mapNotNull { (a.opt(it) as? String)?.takeIf { s -> s.isNotBlank() } } } ?: emptyList()
        val reason = (o.opt("reason") as? String)?.takeIf { it.isNotBlank() }
        val expires = Approvals.clampExpiry(o.optLong("expires_ms", Approvals.DEFAULT_EXPIRY_MS))
        return Incoming.Approval(ApprovalCard(id, question.take(400), details.take(10).map { it.take(500) }, reason?.take(300), Approvals.modeOf(o.opt("mode") as? String), expires))
    }

    private fun base(type: String) = JSONObject().put("v", VERSION).put("type", type)

    /** the user's answer to an approval card: `choice` is `Approve` or `Deny`, `via` is `notification` or `overlay`. */
    fun decision(askId: String, choice: String, via: String): String =
        base("decision").put("askId", askId).put("choice", choice).put("via", via).toString()

    fun hello(deviceId: String, appVersion: String, capabilities: List<String>, sig: String): String =
        base("hello").put("device_id", deviceId).put("app_version", appVersion)
            .put("capabilities", JSONArray(capabilities)).put("sig", sig).toString()

    fun ask(id: String, text: String, speak: Boolean = false, image: String? = null): String =
        base("ask").put("id", id).put("text", text).apply { if (speak) put("speak", true); if (image != null) put("image", image) }.toString()

    /** One piece of a spoken question (docs/PROTOCOL.md, Voice). */
    fun audio(id: String, seq: Int, rate: Int, pcm: ByteArray, last: Boolean, image: String? = null): String =
        base("audio").put("id", id).put("seq", seq).put("rate", rate)
            .put("data", java.util.Base64.getEncoder().encodeToString(pcm)).put("last", last).apply { if (image != null) put("image", image) }.toString()

    /** Largest piece of a shared screenshot per frame: 120 KB of image is 160 KB of base64, under the 256 KiB frame limit (docs/PROTOCOL.md, Screen). */
    const val IMAGE_CHUNK = 120_000

    /** A shared screenshot as numbered `image` frames the gateway joins; the id is what later `ask` and `audio` frames point at. */
    fun imageFrames(id: String, mime: String, bytes: ByteArray): List<String> {
        val n = maxOf(1, (bytes.size + IMAGE_CHUNK - 1) / IMAGE_CHUNK)
        return (0 until n).map { i ->
            val part = bytes.copyOfRange(i * IMAGE_CHUNK, minOf(bytes.size, (i + 1) * IMAGE_CHUNK))
            base("image").put("id", id).put("seq", i).put("mime", mime)
                .put("data", java.util.Base64.getEncoder().encodeToString(part)).put("last", i == n - 1).toString()
        }
    }

    fun pong(t: Long): String = base("pong").put("t", t).toString()

    fun resultOk(id: String, data: Any): String =
        base("result").put("id", id).put("ok", true).put("data", data).toString()

    fun resultError(id: String, code: String, message: String): String =
        base("result").put("id", id).put("ok", false)
            .put("error", JSONObject().put("code", code).put("message", message)).toString()

    fun event(name: String, payload: JSONObject, ts: Long): String =
        base("event").put("name", name).put("payload", payload).put("ts", ts).toString()
}
