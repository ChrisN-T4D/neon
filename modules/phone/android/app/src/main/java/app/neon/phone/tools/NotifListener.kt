package app.neon.phone.tools

import android.app.Notification
import android.content.ComponentName
import android.content.Context
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import androidx.core.app.NotificationManagerCompat
import app.neon.phone.core.NotifPolicy
import app.neon.phone.core.NotifRecord

/** In-memory ring buffer of recent notifications (never written to disk); exposed only through the confirm-tier tool. */
object NotifStore {
    private val items = ArrayDeque<NotifRecord>()

    @Synchronized fun add(r: NotifRecord) {
        items.addLast(r)
        while (items.size > NotifPolicy.MAX_STORED) items.removeFirst()
    }

    @Synchronized fun snapshot(): List<NotifRecord> = items.toList()

    fun isEnabled(ctx: Context): Boolean = NotificationManagerCompat.getEnabledListenerPackages(ctx).contains(ctx.packageName)
}

class NotifListener : NotificationListenerService() {
    override fun onListenerConnected() {
        runCatching { activeNotifications?.forEach(::record) }
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) = record(sbn)

    private fun record(sbn: StatusBarNotification) {
        if (sbn.packageName == packageName) return
        val n = sbn.notification
        if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0 || sbn.isOngoing) return
        val e = n.extras
        NotifStore.add(NotifRecord(
            sbn.packageName,
            e.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty(),
            (e.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: e.getCharSequence(Notification.EXTRA_TEXT))?.toString().orEmpty(),
            sbn.postTime,
        ))
    }

    companion object {
        fun component(ctx: Context) = ComponentName(ctx, NotifListener::class.java)
    }
}
