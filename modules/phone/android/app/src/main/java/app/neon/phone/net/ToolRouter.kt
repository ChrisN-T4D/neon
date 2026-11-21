package app.neon.phone.net

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import androidx.core.content.ContextCompat
import app.neon.phone.confirm.ConfirmHub
import app.neon.phone.core.ConfirmRequest
import app.neon.phone.core.Incoming
import app.neon.phone.core.Tools
import app.neon.phone.core.Wire
import app.neon.phone.tools.Executors
import app.neon.phone.tools.ToolError
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.withTimeout
import org.json.JSONObject

/**
 * Validates and executes one `call`, always returning exactly one `result` frame. Order of checks: known tool ->
 * implemented -> argument schema -> effective tier (app floor vs gateway tier) -> executor.
 */
class ToolRouter(private val context: Context, scope: CoroutineScope) {
    private val exec = Executors(context, scope)
    private val stopRingReceiver = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) { exec.stopRing() }
    }

    init {
        ContextCompat.registerReceiver(context, stopRingReceiver, IntentFilter(Executors.ACTION_STOP_RING), ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    val capabilities: List<String> get() = Tools.implemented

    suspend fun handle(call: Incoming.Call): String {
        if (!Tools.isKnown(call.tool)) return Wire.resultError(call.id, "unknown_tool", "unknown tool ${call.tool}")
        if (!Tools.isImplemented(call.tool)) return Wire.resultError(call.id, "unsupported", "tool ${call.tool} is not implemented in this app version")
        Tools.validate(call.tool, call.args)?.let { return Wire.resultError(call.id, "bad_args", it) }
        val tier = Tools.effectiveTier(call.tool, call.tier)
        if (tier == "never") return Wire.resultError(call.id, "denied", "tool ${call.tool} is not allowed")
        if (tier == "confirm") {
            val req = ConfirmRequest(call.id, call.tool, call.agent.take(64), call.summary.take(300), call.args.toString().take(600))
            ConfirmHub.show(context, req)
            val approved = try {
                ConfirmHub.confirmations.ask(req, (call.deadlineMs - 3_000).coerceIn(5_000, 57_000))
            } finally { ConfirmHub.dismiss(context, call.id) }
            if (!approved) return Wire.resultError(call.id, "denied", "declined on the phone or no answer in time")
        }
        return try {
            val data = withTimeout(call.deadlineMs.coerceIn(1_000, 60_000)) {
                if (call.tool == Tools.SPEAK) exec.speak(call.args) else exec.run(call.tool, call.args)
            }
            Wire.resultOk(call.id, data)
        } catch (e: ToolError) {
            Wire.resultError(call.id, e.code, e.message ?: "")
        } catch (e: TimeoutCancellationException) {
            Wire.resultError(call.id, "timeout", "tool did not finish in time")
        } catch (e: Exception) {
            Wire.resultError(call.id, "internal", e.javaClass.simpleName)
        }
    }

    fun shutdown() {
        runCatching { context.unregisterReceiver(stopRingReceiver) }
        exec.shutdown()
    }
}
