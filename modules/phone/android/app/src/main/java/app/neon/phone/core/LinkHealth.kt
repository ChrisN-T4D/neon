package app.neon.phone.core

/**
 * Pure policy for noticing a dead gateway link (a half-open socket never errors by itself: Android sleep, Wi-Fi to
 * mobile handover, NAT timeout). Kept free of Android types so it is unit-tested on the JVM.
 *
 * Three independent detectors feed the service's reconnect loop:
 *  1. OkHttp protocol ping every [PING_INTERVAL_S]; a missing pong fails the socket (onFailure).
 *  2. [isStale]: no text frame at all for [WATCHDOG_MS]. The gateway sends an app-level ping every 25 s, so a healthy
 *     link is never silent for long.
 *  3. [NetTracker]: the default network changed or was lost, so the old socket cannot be good any more.
 */
object LinkPolicy {
    const val PING_INTERVAL_S = 20L
    const val WATCHDOG_MS = 60_000L
    const val WATCHDOG_CHECK_MS = 10_000L

    fun isStale(nowMs: Long, lastRxMs: Long, limitMs: Long = WATCHDOG_MS): Boolean = nowMs - lastRxMs > limitMs
}

enum class NetAction { NONE, KICK, RESET }

/**
 * Turns default-network callbacks into actions. KICK = "not connected, try now instead of waiting out the backoff";
 * RESET = "tear down the live socket (it was opened on a network that is gone) and reconnect now".
 */
class NetTracker {
    private var current: Long? = null
    private var linkNet: Long? = null
    private var open = false

    @Synchronized fun linkOpened() { open = true; linkNet = current }
    @Synchronized fun linkClosed() { open = false; linkNet = null }

    @Synchronized fun onAvailable(id: Long): NetAction {
        val changed = current != id
        current = id
        return when {
            !open -> NetAction.KICK
            changed && linkNet != null && linkNet != id -> NetAction.RESET
            else -> NetAction.NONE
        }
    }

    @Synchronized fun onLost(id: Long): NetAction {
        if (current != id) return NetAction.NONE
        current = null
        return if (open && linkNet == id) NetAction.RESET else NetAction.NONE
    }
}
