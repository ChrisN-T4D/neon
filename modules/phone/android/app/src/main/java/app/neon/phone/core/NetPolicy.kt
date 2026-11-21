package app.neon.phone.core

import java.net.URI

/**
 * Transport rules (copied in spirit from OpenClaw's Android node): plaintext http/ws only to loopback, private LAN,
 * the Tailscale CGNAT range, *.local and *.ts.net; anything else must be https/wss.
 */
object NetPolicy {
    fun isPrivateHost(host: String): Boolean {
        val h = host.lowercase().trim('[', ']')
        if (h == "localhost" || h == "::1" || h.endsWith(".local") || h.endsWith(".ts.net")) return true
        val p = h.split('.')
        if (p.size != 4) return false
        val n = p.map { it.toIntOrNull() ?: return false }
        if (n.any { it !in 0..255 }) return false
        return n[0] == 127 || n[0] == 10 ||
            (n[0] == 172 && n[1] in 16..31) ||
            (n[0] == 192 && n[1] == 168) ||
            (n[0] == 100 && n[1] in 64..127)
    }

    /** Normalise user input to `scheme://host[:port]` or null when it is unusable or would be insecure plaintext. */
    fun normalizeBase(input: String): String? {
        val raw = input.trim().let { if ("://" in it) it else "http://$it" }
        val u = try { URI(raw) } catch (e: Exception) { return null }
        val scheme = u.scheme?.lowercase() ?: return null
        val host = u.host ?: return null
        if (scheme != "http" && scheme != "https") return null
        if (scheme == "http" && !isPrivateHost(host)) return null
        val port = if (u.port >= 0) ":${u.port}" else ""
        return "$scheme://$host$port"
    }

    fun pairUrl(base: String) = "$base/pair"

    fun deviceUrl(base: String) = base.replaceFirst("http", "ws") + "/device"
}

object Backoff {
    /** 1 s doubling to 60 s, +-25 % jitter (`jitter` in 0..1), never above 60 s (PROTOCOL.md section 3). */
    fun delayMs(attempt: Int, jitter: Double): Long {
        val base = minOf(60_000L, 1_000L shl attempt.coerceIn(0, 6))
        return minOf(60_000L, (base * (0.75 + 0.5 * jitter)).toLong())
    }
}
