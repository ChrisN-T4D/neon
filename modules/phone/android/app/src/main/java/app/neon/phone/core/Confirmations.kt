package app.neon.phone.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.ConcurrentHashMap

/** What the confirm screen shows. `agentSummary` is agent-supplied text (labelled as such); `tool` and `args` are the real call. */
data class ConfirmRequest(val id: String, val tool: String, val agent: String, val agentSummary: String, val args: String)

/**
 * Pending on-phone confirmations (docs/PROTOCOL.md section 4). Only an on-device tap resolves a request; no answer
 * within the timeout counts as declined, so every path fails closed.
 */
class Confirmations {
    private val waiting = ConcurrentHashMap<String, CompletableDeferred<Boolean>>()
    private val _pending = MutableStateFlow<List<ConfirmRequest>>(emptyList())
    val pending: StateFlow<List<ConfirmRequest>> = _pending

    /** Suspends until the user answers; returns true only on an explicit approval before [timeoutMs]. */
    suspend fun ask(req: ConfirmRequest, timeoutMs: Long): Boolean {
        val d = CompletableDeferred<Boolean>()
        if (waiting.putIfAbsent(req.id, d) != null) return false          // duplicate id: refuse
        _pending.value = _pending.value + req
        try {
            return withTimeoutOrNull(timeoutMs) { d.await() } ?: false
        } finally {
            waiting.remove(req.id)
            _pending.value = _pending.value.filterNot { it.id == req.id }
        }
    }

    /** Called from the confirm UI. Returns false if the request is gone (expired or already answered). */
    fun resolve(id: String, approve: Boolean): Boolean = waiting[id]?.complete(approve) == true
}
