package app.neon.phone.core

import java.net.URI

/** The sign-in server (Authelia) a Neon install sends people to. The app's web view keeps pages inside itself only for Neon's own host, this
 *  server once the person has confirmed it, and a build's trusted suffix; anything else opens in the browser. Every install has its own sign-in
 *  server, so the app asks for it instead of carrying one. Pure Kotlin, unit-tested. */
object SignIn {
    /** What the app asks Neon, in order, to learn where it signs people in: Neon's own sign-in start, then its front page (a proxy in front may redirect). */
    val PROBE_PATHS = listOf("/auth/login?next=%2F", "/")

    /** An HTTPS origin such as "https://auth.example.com", or null when the input is not one. Authelia works only over HTTPS. */
    fun normalize(input: String?): String? {
        val s = input?.trim().orEmpty()
        if (s.isEmpty()) return null
        val u = runCatching { URI(if ("://" in s) s else "https://$s") }.getOrNull() ?: return null
        if (u.scheme?.lowercase() != "https" || u.rawUserInfo != null) return null
        val host = u.host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
        val port = if (u.port >= 0 && u.port != 443) ":${u.port}" else ""
        return "https://$host$port"
    }

    /** The sign-in server a redirect from Neon points at, as an origin; null when the redirect stays on Neon's own origin or is not HTTPS. */
    fun fromRedirect(neonBase: String, location: String?): String? {
        if (location.isNullOrBlank()) return null
        val target = runCatching { URI(neonBase).resolve(location.trim()) }.getOrNull() ?: return null
        val origin = normalize(target.toString()) ?: return null
        return if (origin == normalize(neonBase)) null else origin
    }

    fun host(origin: String?): String? = origin?.let { runCatching { URI(it).host?.lowercase() }.getOrNull() }

    /** May the web view open an HTTPS page on this host itself? Neon's own host, the confirmed sign-in server, or a build's trusted suffix. */
    fun inApp(host: String?, neonHost: String, signInHost: String?, trustedSuffix: String): Boolean {
        val h = host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return false
        return h == neonHost.lowercase() || (signInHost != null && h == signInHost.lowercase()) ||
            (trustedSuffix.isNotEmpty() && h.endsWith(trustedSuffix.lowercase()))
    }
}
