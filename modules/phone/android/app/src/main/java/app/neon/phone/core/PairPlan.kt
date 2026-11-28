package app.neon.phone.core

import java.net.URI

/** How the app pairs with a phone gateway it was given one or more addresses for: Neon's "Pair this phone" passes every route the gateway has,
 *  a typed address is one. Pure Kotlin, unit-tested. */
object PairPlan {
    /** The addresses to try, in order. An https address on a home or Tailscale host is followed by its http twin: the gateway speaks plain HTTP
     *  there, and typing "https://" is an easy slip that otherwise ends in a TLS error nobody can read. */
    fun candidates(inputs: List<String>): List<String> {
        val out = mutableListOf<String>()
        for (i in inputs) {
            val n = NetPolicy.normalizeBase(i) ?: continue
            out += n
            if (n.startsWith("https://")) {
                val host = runCatching { URI(n).host }.getOrNull() ?: continue
                if (NetPolicy.isPrivateHost(host)) out += "http://" + n.removePrefix("https://")
            }
        }
        return out.distinct()
    }

    /** The backup routes kept after pairing through `worked`: every other address given or tried, then the gateway's own list. Kept even when
     *  one failed today (Tailscale off at home), so the phone can still use it from elsewhere. */
    fun fallbacks(worked: String, inputs: List<String>, gatewayFallbacks: List<String>): List<String> =
        (candidates(inputs) + gatewayFallbacks.mapNotNull(NetPolicy::normalizeBase)).distinct().filter { it != worked }

    /** What to tell the person when no address answered: what was tried, and the likely fix in plain words. */
    fun unreachable(tried: List<String>): String {
        val kinds = tried.map(Routes::label).toSet()
        val tips = buildList {
            if ("Tailscale" in kinds) add("turn on Tailscale")
            if ("LAN" in kinds) add("join your home Wi-Fi")
        }
        val fix = if (tips.isEmpty()) "Check the address Neon shows and that the phone gateway is running." else "On this phone, ${tips.joinToString(" or ")}, then try again."
        return "Could not reach the phone gateway (tried ${tried.joinToString(", ")}). $fix"
    }
}
