package app.neon.phone.voice

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import app.neon.phone.HomeActivity

/**
 * Keeps the process in the foreground, with the "microphone in use" notification, while [VoiceSession] runs a conversation.
 * It holds no state of its own: [VoiceSession] starts and stops it. If Android destroys it, the session ends too.
 */
class VoiceService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) { VoiceSession.stop("stopped from the notification"); stopSelf(); return START_NOT_STICKY }
        if (!VoiceSession.isActive) { stopSelf(); return START_NOT_STICKY } // the session ended before the service got going
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "Voice conversation", NotificationManager.IMPORTANCE_LOW)
        )
        session = VoiceSession.sessionId
        ServiceCompat.startForeground(this, NOTIF_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        return START_NOT_STICKY // never restarted on its own: a conversation does not resume after the process dies
    }

    private var session = -1 // the conversation this service was started for; a late destroy of an old service must not end a newer one

    override fun onDestroy() {
        VoiceSession.stop("service destroyed", session)
        super.onDestroy()
    }

    private fun notification(): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, HomeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 2, Intent(this, VoiceService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(app.neon.phone.R.drawable.ic_notif_neon)
            .setContentTitle("Neon is listening").setContentText("Voice conversation is on")
            .setContentIntent(open).addAction(0, "Stop", stop)
            .setOngoing(true).setOnlyAlertOnce(true).setCategory(NotificationCompat.CATEGORY_SERVICE).build()
    }

    companion object {
        const val ACTION_STOP = "app.neon.phone.VOICE_STOP"
        private const val CHANNEL = "voice"
        private const val NOTIF_ID = 2
    }
}
