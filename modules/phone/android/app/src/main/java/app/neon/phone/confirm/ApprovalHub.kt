package app.neon.phone.confirm

import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.app.NotificationCompat
import app.neon.phone.core.ApprovalButton
import app.neon.phone.core.ApprovalCard
import app.neon.phone.core.ApprovalMode
import app.neon.phone.core.Approvals
import app.neon.phone.core.Incoming
import app.neon.phone.core.Tap
import app.neon.phone.core.Wire
import app.neon.phone.net.AskBus
import app.neon.phone.ui.NeonTheme
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * The shell's approval cards on this phone (docs/PROTOCOL.md, "Approval cards on the phone"): a high-importance notification per card, with
 * buttons that follow the card's mode, an overlay card for the details mode, and `decision` frames back to the gateway. Cards live in memory
 * only; every card is also denied by the shell after its own expiry, and its notification times out with it, so nothing here can outlive it.
 * The shell, not this app, decides what an answer may do: it refuses an Approve from a notification for a card that is not `quick`.
 */
object ApprovalHub {
    /** A card that arrived, with the wall-clock moment it expires (computed on this phone from the time left the gateway sent). */
    data class Live(val card: ApprovalCard, val expiresAt: Long)

    private const val CHANNEL = "approvals"
    private const val ACTION_TAP = "app.neon.phone.APPROVAL_TAP"
    const val EXTRA_ID = "askId"
    private const val PROBLEM_TIMEOUT_MS = 60_000L

    private val _cards = MutableStateFlow<Map<String, Live>>(emptyMap())
    val cards: StateFlow<Map<String, Live>> = _cards
    private val main = Handler(Looper.getMainLooper())
    /** Questions of the decisions sent and not yet reported on, so a failure can name the card. */
    private val inFlight = java.util.concurrent.ConcurrentHashMap<String, String>()

    private fun nm(ctx: Context) = ctx.getSystemService(NotificationManager::class.java)

    fun show(ctx: Context, card: ApprovalCard) {
        val live = Live(card, System.currentTimeMillis() + card.expiresMs)
        _cards.value = _cards.value + (card.askId to live)
        nm(ctx).createNotificationChannel(NotificationChannel(CHANNEL, "Approval requests", NotificationManager.IMPORTANCE_HIGH).apply { description = "Neon asks for your OK on a change" })
        val id = Approvals.notifId(card.askId)
        val b = NotificationCompat.Builder(ctx, CHANNEL)
            .setSmallIcon(app.neon.phone.R.drawable.ic_notif_alert)
            .setContentTitle(card.question).setContentText(card.reason ?: if (card.mode == ApprovalMode.QUICK) "Neon asks for your OK" else "Open to read the details")
            .setStyle(NotificationCompat.BigTextStyle().bigText(Approvals.bodyText(card).ifEmpty { card.question }))
            .setPriority(NotificationCompat.PRIORITY_HIGH).setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setContentIntent(openCard(ctx, card.askId)).setAutoCancel(true).setOnlyAlertOnce(true)
            .setTimeoutAfter(card.expiresMs)   // the shell denies the card at the same moment, so the buttons go away with it
            // the words of a card can be private: a locked phone shows only that something is waiting
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(NotificationCompat.Builder(ctx, CHANNEL).setSmallIcon(app.neon.phone.R.drawable.ic_notif_alert).setContentTitle("Neon needs your OK").setTimeoutAfter(card.expiresMs).build())
        for (button in Approvals.buttons(card.mode)) {
            val action = NotificationCompat.Action.Builder(0, Approvals.label(button), if (button == ApprovalButton.OPEN) openCard(ctx, card.askId) else tapIntent(ctx, live, button))
            if (button == ApprovalButton.APPROVE) action.setAuthenticationRequired(true)   // Android 12+: the phone must be unlocked for the tap to count
            b.addAction(action.build())
        }
        nm(ctx).notify(id, b.build())
        main.removeCallbacksAndMessages(card.askId)
        main.postDelayed({ expire(ctx, card.askId) }, card.askId, card.expiresMs)
    }

    /** The card was answered somewhere else (or the shell expired it). */
    fun cancel(ctx: Context, askId: String) {
        forget(ctx, askId)
        inFlight.remove(askId)
    }

    private fun expire(ctx: Context, askId: String) = forget(ctx, askId)

    private fun forget(ctx: Context, askId: String) {
        main.removeCallbacksAndMessages(askId)
        _cards.value = _cards.value - askId
        nm(ctx).cancel(Approvals.notifId(askId))
    }

    private fun openCard(ctx: Context, askId: String): PendingIntent = PendingIntent.getActivity(
        ctx, Approvals.notifId(askId) * 4,
        Intent(ctx, ApprovalActivity::class.java).putExtra(EXTRA_ID, askId).setData(Uri.parse("neon-approval://$askId/open")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun tapIntent(ctx: Context, live: Live, button: ApprovalButton): PendingIntent = PendingIntent.getBroadcast(
        ctx, Approvals.notifId(live.card.askId) * 4 + 1 + button.ordinal,
        Intent(ctx, ApprovalReceiver::class.java).setAction(ACTION_TAP).setData(Uri.parse("neon-approval://${live.card.askId}/${button.name}"))
            .putExtra(EXTRA_ID, live.card.askId).putExtra("button", button.name).putExtra("mode", if (live.card.mode == ApprovalMode.QUICK) "quick" else "details").putExtra("expiresAt", live.expiresAt),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    /** A tap on a notification button. The mode and expiry travel in the intent, so a tap still behaves if this process was restarted meanwhile. */
    fun tap(ctx: Context, askId: String, button: ApprovalButton, mode: ApprovalMode, expiresAt: Long) {
        val locked = ctx.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true
        when (val t = Approvals.resolveTap(button, mode, locked, Approvals.isExpired(System.currentTimeMillis(), expiresAt))) {
            is Tap.Send -> decide(ctx, askId, t.choice, Approvals.VIA_NOTIFICATION)
            Tap.Expired -> forget(ctx, askId)
            Tap.NeedUnlock -> {}   // the notification stays; the tap counts once the phone is unlocked
            Tap.OpenCard -> ctx.startActivity(Intent(ctx, ApprovalActivity::class.java).putExtra(EXTRA_ID, askId).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }

    /** Sends the user's answer to the gateway. If the phone is offline nothing is sent and they are told, with the card left where it is. */
    fun decide(ctx: Context, askId: String, choice: String, via: String): Boolean {
        val question = _cards.value[askId]?.card?.question
        if (!AskBus.sendRaw(Wire.decision(askId, choice, via))) {
            problem(ctx, askId, question, "Neon is not connected, so your answer was not sent. Open Neon and try again.")
            return false
        }
        if (question != null) inFlight[askId] = question
        forget(ctx, askId)   // the shell confirms with an approval_cancel (and a decision_result if it did not go through)
        return true
    }

    /** The gateway's report on a decision. Success is silent (the notification is already gone); a failure says so. */
    fun onResult(ctx: Context, r: Incoming.DecisionResult) {
        val question = inFlight.remove(r.askId)
        if (!r.ok) problem(ctx, r.askId, question, "Your answer did not go through: ${r.error ?: "unknown error"}. You can still answer on the web.")
    }

    private fun problem(ctx: Context, askId: String, question: String?, text: String) {
        nm(ctx).createNotificationChannel(NotificationChannel(CHANNEL, "Approval requests", NotificationManager.IMPORTANCE_HIGH))
        nm(ctx).notify(Approvals.notifId(askId) + 1, NotificationCompat.Builder(ctx, CHANNEL)
            .setSmallIcon(app.neon.phone.R.drawable.ic_notif_alert)
            .setContentTitle(question?.let { "Not sent: $it" } ?: "Approval not sent").setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setAutoCancel(true).setTimeoutAfter(PROBLEM_TIMEOUT_MS).build())
    }
}

class ApprovalReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getStringExtra(ApprovalHub.EXTRA_ID)?.takeIf { Approvals.validId(it) } ?: return
        val button = Approvals.buttonOf(intent.getStringExtra("button")) ?: return
        ApprovalHub.tap(context.applicationContext, id, button, Approvals.modeOf(intent.getStringExtra("mode")), intent.getLongExtra("expiresAt", 0L))
    }
}

/** The card a details-mode notification opens: question, detail lines and reason, with Approve and Deny. It is not shown over the lock screen. */
class ApprovalActivity : ComponentActivity() {
    private var askId by mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        askId = intent.getStringExtra(ApprovalHub.EXTRA_ID)
        setContent { NeonTheme { ApprovalScreen(askId) { finish() } } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        askId = intent.getStringExtra(ApprovalHub.EXTRA_ID)
    }
}

@Composable
private fun ApprovalScreen(askId: String?, onClose: () -> Unit) {
    val cards by ApprovalHub.cards.collectAsState()
    val live = askId?.let { cards[it] }
    val ctx = LocalContext.current
    Column(Modifier.padding(24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (live == null) {   // answered elsewhere, expired, or the app was restarted since
            Text("This request is no longer waiting.", style = MaterialTheme.typography.titleMedium)
            Button(onClick = onClose) { Text("Close") }
        } else {
            val card = live.card
            Text(card.question, style = MaterialTheme.typography.headlineSmall)
            card.details.forEach { Text(it, fontSize = 14.sp) }
            card.reason?.let { Text("Why: $it", fontSize = 14.sp) }
            Text("Neon proposed this. It is done only if you approve.", fontSize = 12.sp)
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxWidth()) {
                OutlinedButton(onClick = { if (ApprovalHub.decide(ctx, card.askId, Approvals.DENY, Approvals.VIA_OVERLAY)) onClose() }) { Text("Deny") }
                Button(onClick = { if (ApprovalHub.decide(ctx, card.askId, Approvals.APPROVE, Approvals.VIA_OVERLAY)) onClose() }) { Text("Approve") }
            }
        }
    }
}
