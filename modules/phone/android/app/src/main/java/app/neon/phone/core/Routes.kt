package app.neon.phone.core

import java.net.URI

/** The ordered gateway routes: the paired address first, then the backups. Pure Kotlin so it is unit-tested. */
object Routes {
    /** Backup routes for a phone paired before the gateway sent its own (a build may carry them; empty otherwise). Pairing stores the
     *  routes the gateway gives, so a new pairing never depends on this. */
    val DEFAULT_FALLBACKS: List<String> = app.neon.phone.BuildConfig.GATEWAY_FALLBACKS.split(",").map { it.trim() }.filter { it.isNotEmpty() }

    /** Primary first, then fallbacks; anything NetPolicy refuses is dropped and duplicates are removed. */
    fun candidates(primary: String?, fallbacks: List<String>): List<String> =
        (listOf(primary) + fallbacks).mapNotNull { it?.let(NetPolicy::normalizeBase) }.distinct()

    fun label(base: String): String {
        val u = runCatching { URI(base) }.getOrNull() ?: return base
        val host = u.host?.lowercase() ?: return base
        if (u.scheme == "https") return "Public"
        val n = host.split('.').mapNotNull { it.toIntOrNull() }
        return when {
            host.endsWith(".ts.net") || (n.size == 4 && n[0] == 100 && n[1] in 64..127) -> "Tailscale"
            else -> "LAN"
        }
    }
}

/** Walks the routes: move on when one fails, say when a whole pass has failed, and start over from the first after a session. */
class RoutePlan(val routes: List<String>) {
    private var index = 0

    fun current(): String = routes[index]

    /** A session was established (even if it later dropped): prefer the first route again next time. */
    fun onConnected() { index = 0 }

    /** The route failed before authenticating. Returns true when every route has now failed in turn, so the caller backs off. */
    fun onFailed(): Boolean { index = (index + 1) % routes.size; return index == 0 }
}
