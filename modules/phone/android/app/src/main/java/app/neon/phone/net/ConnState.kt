package app.neon.phone.net

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

enum class Conn { STOPPED, CONNECTING, AUTHENTICATING, CONNECTED, WAITING, REJECTED }

data class ConnInfo(val state: Conn = Conn.STOPPED, val detail: String = "", val since: Long = 0L, val hint: String = "")

/** Process-wide connection status shown in the UI and the foreground notification. */
object ConnState {
    private val _info = MutableStateFlow(ConnInfo())
    val info: StateFlow<ConnInfo> = _info
    /** A plain-language reason the preferred (Tailscale) route is not working, shown beside the status; empty when there is none. */
    @Volatile var hint: String = ""
        private set

    fun set(state: Conn, detail: String = "") { _info.value = ConnInfo(state, detail, System.currentTimeMillis(), hint) }

    fun setHint(h: String) { hint = h; _info.value = _info.value.copy(hint = h) }
}
