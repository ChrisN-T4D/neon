package app.neon.phone.tools

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.provider.Settings
import android.provider.AlarmClock
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import app.neon.phone.core.Tools
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.util.Locale
import java.util.concurrent.atomic.AtomicInteger

/** Thrown by an executor to produce a protocol error result (code is one of PROTOCOL.md's error codes). */
class ToolError(val code: String, message: String) : Exception(message)

/** Android implementations of the A2 auto-tier tools. Arguments are already validated by [Tools.validate]. */
class Executors(context: Context, private val scope: CoroutineScope) {
    private val ctx = context.applicationContext
    private val nextId = AtomicInteger(1000)
    private var ringJob: Job? = null
    private var ringtone: android.media.Ringtone? = null
    @Volatile private var torchOn = false
    @Volatile private var torchTracked = false
    private var tts: TextToSpeech? = null
    private var ttsReady: CompletableDeferred<Boolean>? = null

    fun run(tool: String, args: JSONObject): Any = when (tool) {
        Tools.NOTIFY -> notify(args)
        Tools.RING -> ring(args)
        Tools.TORCH -> torch(args.getString("state"))
        Tools.LAUNCH_APP -> launch(args)
        Tools.SET_TIMER -> setTimer(args)
        Tools.SET_ALARM -> setAlarm(args)
        Tools.BATTERY -> battery()
        Tools.READ_NOTIFICATIONS -> readNotifications(args)
        else -> throw ToolError("unsupported", "tool $tool is not implemented")
    }

    // ---- notify -------------------------------------------------------------------------------
    private fun notify(a: JSONObject): JSONObject {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        if (!nm.areNotificationsEnabled()) throw ToolError("permission_missing", "notifications are disabled for this app")
        val channel = a.optString("channel", "agent")
        nm.createNotificationChannel(NotificationChannel("agent_$channel", "Agent: $channel", NotificationManager.IMPORTANCE_DEFAULT))
        val n = NotificationCompat.Builder(ctx, "agent_$channel")
            .setSmallIcon(app.neon.phone.R.drawable.ic_notif_neon)
            .setContentTitle(a.optString("title", "Assistant")).setContentText(a.getString("text"))
            .setStyle(NotificationCompat.BigTextStyle().bigText(a.getString("text")))
            .setAutoCancel(true).build()
        nm.notify(nextId.incrementAndGet(), n)
        return JSONObject().put("posted", true)
    }

    // ---- speak (suspending; called from the router) --------------------------------------------
    suspend fun speak(a: JSONObject): JSONObject {
        val engine = ensureTts()
        val lang = a.optString("lang", "")
        if (lang.isNotEmpty()) {
            val r = engine.setLanguage(Locale.forLanguageTag(lang))
            if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) throw ToolError("bad_args", "language $lang is not available")
        }
        val rc = engine.speak(a.getString("text"), TextToSpeech.QUEUE_ADD, null, "u${nextId.incrementAndGet()}")
        if (rc != TextToSpeech.SUCCESS) throw ToolError("internal", "text-to-speech refused the request")
        return JSONObject().put("spoken", true)
    }

    private suspend fun ensureTts(): TextToSpeech {
        tts?.let { if (ttsReady?.isCompleted == true) return it }
        val ready = CompletableDeferred<Boolean>().also { ttsReady = it }
        val e = TextToSpeech(ctx) { status -> ready.complete(status == TextToSpeech.SUCCESS) }
        e.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(id: String?) {}
            override fun onDone(id: String?) {}
            @Deprecated("deprecated in API") override fun onError(id: String?) {}
        })
        tts = e
        if (withTimeoutOrNull(5_000) { ready.await() } != true) { e.shutdown(); tts = null; throw ToolError("internal", "text-to-speech engine did not start") }
        return e
    }

    // ---- ring ----------------------------------------------------------------------------------
    private fun ring(a: JSONObject): JSONObject {
        val seconds = a.optInt("seconds", 20)
        val alarm = a.optBoolean("override_silent", true)
        stopRing()
        val uri = RingtoneManager.getActualDefaultRingtoneUri(ctx, RingtoneManager.TYPE_RINGTONE)
            ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
        val rt = RingtoneManager.getRingtone(ctx, uri) ?: throw ToolError("internal", "no ringtone available")
        rt.audioAttributes = AudioAttributes.Builder()
            .setUsage(if (alarm) AudioAttributes.USAGE_ALARM else AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
        rt.isLooping = true
        rt.play()
        ringtone = rt
        postStopNotification()
        ringJob = scope.launch { delay(seconds * 1000L); stopRing() }
        return JSONObject().put("started", true)
    }

    fun stopRing() {
        ringJob?.cancel(); ringJob = null
        runCatching { ringtone?.stop() }; ringtone = null
        ctx.getSystemService(NotificationManager::class.java).cancel(RING_NOTIF_ID)
    }

    private fun postStopNotification() {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel("ring", "Ringing", NotificationManager.IMPORTANCE_HIGH))
        val stop = PendingIntent.getBroadcast(ctx, 7, Intent(ACTION_STOP_RING).setPackage(ctx.packageName), PendingIntent.FLAG_IMMUTABLE)
        nm.notify(RING_NOTIF_ID, NotificationCompat.Builder(ctx, "ring").setSmallIcon(app.neon.phone.R.drawable.ic_notif_ring)
            .setContentTitle("Phone is ringing").setContentText("Tap to stop").setContentIntent(stop).setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH).build())
    }

    // ---- torch ---------------------------------------------------------------------------------
    private fun torch(state: String): JSONObject {
        val cm = ctx.getSystemService(CameraManager::class.java)
        val id = cm.cameraIdList.firstOrNull {
            val c = cm.getCameraCharacteristics(it)
            c.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true && c.get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_BACK
        } ?: throw ToolError("unsupported", "no flashlight on this device")
        if (!torchTracked) {
            cm.registerTorchCallback(object : CameraManager.TorchCallback() {
                override fun onTorchModeChanged(cameraId: String, enabled: Boolean) { if (cameraId == id) torchOn = enabled }
            }, android.os.Handler(android.os.Looper.getMainLooper()))
            torchTracked = true
        }
        val want = when (state) { "on" -> true; "off" -> false; else -> !torchOn }
        try { cm.setTorchMode(id, want) } catch (e: Exception) { throw ToolError("internal", "could not switch the torch: ${e.message}") }
        torchOn = want
        return JSONObject().put("state", if (want) "on" else "off")
    }

    // ---- Clock app -----------------------------------------------------------------------------
    private fun setTimer(a: JSONObject): JSONObject {
        val intent = Intent(AlarmClock.ACTION_SET_TIMER)
            .putExtra(AlarmClock.EXTRA_LENGTH, a.getInt("seconds"))
            .putExtra(AlarmClock.EXTRA_SKIP_UI, true)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (a.has("label")) intent.putExtra(AlarmClock.EXTRA_MESSAGE, a.getString("label"))
        try { ctx.startActivity(intent) }
        catch (e: android.content.ActivityNotFoundException) { throw ToolError("unsupported", "no Clock app can start a timer") }
        catch (e: SecurityException) { throw ToolError("permission_missing", "Clock app refused timer access") }
        return JSONObject().put("started", true)
    }

    private fun setAlarm(a: JSONObject): JSONObject {
        val intent = Intent(AlarmClock.ACTION_SET_ALARM)
            .putExtra(AlarmClock.EXTRA_HOUR, a.getInt("hour"))
            .putExtra(AlarmClock.EXTRA_MINUTES, a.getInt("minute"))
            .putExtra(AlarmClock.EXTRA_SKIP_UI, true)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (a.has("label")) intent.putExtra(AlarmClock.EXTRA_MESSAGE, a.getString("label"))
        try { ctx.startActivity(intent) }
        catch (e: android.content.ActivityNotFoundException) { throw ToolError("unsupported", "no Clock app can set an alarm") }
        catch (e: SecurityException) { throw ToolError("permission_missing", "Clock app refused alarm access") }
        return JSONObject().put("set", true)
    }

    // ---- launch_app ----------------------------------------------------------------------------
    private fun launch(a: JSONObject): JSONObject {
        if (!Settings.canDrawOverlays(ctx))
            throw ToolError("permission_missing", "grant 'Display over other apps' to this app so Android lets it start apps from the background")
        val intent: Intent = if (a.has("package")) {
            val pkg = a.getString("package")
            if (Tools.isDeniedPackage(pkg)) throw ToolError("denied", "package $pkg is on the deny-list")
            ctx.packageManager.getLaunchIntentForPackage(pkg) ?: throw ToolError("bad_args", "package $pkg is not installed or has no launcher activity")
        } else {
            Intent(Intent.ACTION_VIEW, Uri.parse(a.getString("uri").trim())).addCategory(Intent.CATEGORY_BROWSABLE)
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val target = intent.resolveActivity(ctx.packageManager)
        if (target != null && Tools.isDeniedPackage(target.packageName)) throw ToolError("denied", "target ${target.packageName} is on the deny-list")
        try { ctx.startActivity(intent) } catch (e: Exception) { throw ToolError("internal", "could not start: ${e.javaClass.simpleName}") }
        return JSONObject().put("launched", true)
    }

    // ---- read_notifications (confirm tier; the router has already obtained approval) -----------------
    private fun readNotifications(a: JSONObject): Any {
        if (!NotifStore.isEnabled(ctx)) throw ToolError("permission_missing", "grant 'Notification access' to this app in Android settings")
        return app.neon.phone.core.NotifPolicy.query(NotifStore.snapshot(), a)
    }

    // ---- battery -------------------------------------------------------------------------------
    private fun battery(): JSONObject {
        val i = ctx.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED)) ?: throw ToolError("internal", "battery state unavailable")
        val level = i.getIntExtra(BatteryManager.EXTRA_LEVEL, -1); val scale = i.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
        val status = i.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
        val charging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL
        return JSONObject().put("percent", if (level >= 0 && scale > 0) level * 100 / scale else JSONObject.NULL).put("charging", charging)
    }

    fun shutdown() { stopRing(); tts?.shutdown(); tts = null }

    companion object {
        const val ACTION_STOP_RING = "app.neon.phone.STOP_RING"
        const val RING_NOTIF_ID = 2
    }
}
