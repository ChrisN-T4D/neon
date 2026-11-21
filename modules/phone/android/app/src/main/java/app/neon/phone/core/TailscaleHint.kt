package app.neon.phone.core

/** What to tell the user when the Tailscale route to the gateway fails (the usual cause: Tailscale on the phone got switched off or dropped on a new wifi). */
object TailscaleHint {
    const val OFF = "Tailscale looks off. Open Tailscale and turn it on."
    const val ON_BUT_BLOCKED = "Tailscale is on but can't reach the gateway."

    /** [tailscaleFailed]: the Tailscale route failed before the gateway answered. [vpnActive]: the phone has a VPN up (Tailscale is one). Null = nothing to say. */
    fun message(tailscaleFailed: Boolean, vpnActive: Boolean): String? = when {
        !tailscaleFailed -> null
        vpnActive -> ON_BUT_BLOCKED
        else -> OFF
    }
}
