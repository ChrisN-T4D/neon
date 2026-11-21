package app.neon.phone.confirm

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import app.neon.phone.ui.NeonTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.app.NotificationCompat
import app.neon.phone.core.ConfirmRequest
import app.neon.phone.core.Confirmations

/** Process-wide confirmation state plus the UI hooks (heads-up notification, and the full screen when allowed). */
object ConfirmHub {
    val confirmations = Confirmations()
    private const val CHANNEL = "confirm"
    private const val ACTION = "app.neon.phone.CONFIRM_ANSWER"

    private fun notifId(id: String) = 100 + (id.hashCode() and 0xFFFF)

    fun show(ctx: Context, req: ConfirmRequest) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Confirmations", NotificationManager.IMPORTANCE_HIGH))
        fun answer(approve: Boolean) = PendingIntent.getBroadcast(
            ctx, notifId(req.id) * 2 + if (approve) 1 else 0,
            Intent(ctx, ConfirmReceiver::class.java).setAction(ACTION).putExtra("id", req.id).putExtra("approve", approve),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val open = PendingIntent.getActivity(ctx, notifId(req.id), Intent(ctx, ConfirmActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE)
        nm.notify(notifId(req.id), NotificationCompat.Builder(ctx, CHANNEL)
            .setSmallIcon(app.neon.phone.R.drawable.ic_notif_alert)
            .setContentTitle("Allow ${req.agent} to use ${req.tool}?")
            .setContentText("Tap to review the request")
            .setContentIntent(open).setAutoCancel(true).setPriority(NotificationCompat.PRIORITY_HIGH)
            .addAction(0, "Deny", answer(false)).addAction(0, "Approve", answer(true)).build())
        if (Settings.canDrawOverlays(ctx)) runCatching {
            ctx.startActivity(Intent(ctx, ConfirmActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION))
        }
    }

    fun dismiss(ctx: Context, id: String) {
        ctx.getSystemService(NotificationManager::class.java).cancel(notifId(id))
    }

    fun answer(ctx: Context, id: String, approve: Boolean) {
        confirmations.resolve(id, approve)
        dismiss(ctx, id)
    }
}

class ConfirmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getStringExtra("id") ?: return
        ConfirmHub.answer(context, id, intent.getBooleanExtra("approve", false))
    }
}

class ConfirmActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setShowWhenLocked(true); setTurnScreenOn(true)
        setContent { NeonTheme { ConfirmScreen { finish() } } }
    }
}

@Composable
private fun ConfirmScreen(onDone: () -> Unit) {
    val pending by ConfirmHub.confirmations.pending.collectAsState()
    val req = pending.firstOrNull()
    LaunchedEffect(req) { if (req == null) onDone() }
    if (req == null) return
    val ctx = androidx.compose.ui.platform.LocalContext.current
    Column(Modifier.padding(24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("Allow this action?", style = MaterialTheme.typography.headlineSmall)
        Text("Agent: ${req.agent}")
        Text("Tool: ${req.tool}", fontFamily = FontFamily.Monospace)
        Text("Arguments: ${req.args}", fontFamily = FontFamily.Monospace, fontSize = 12.sp)
        Text("The agent says: \"${req.agentSummary}\"", fontSize = 12.sp)
        if (pending.size > 1) Text("${pending.size - 1} more waiting", fontSize = 12.sp)
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxWidth()) {
            OutlinedButton(onClick = { ConfirmHub.answer(ctx, req.id, false) }) { Text("Deny") }
            Button(onClick = { ConfirmHub.answer(ctx, req.id, true) }) { Text("Approve") }
        }
    }
}
