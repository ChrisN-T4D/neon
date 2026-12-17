package app.neon.phone.net

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.IBinder
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import app.neon.phone.MainActivity
import app.neon.phone.confirm.ApprovalHub
import app.neon.phone.core.Backoff
import app.neon.phone.core.Handshake
import app.neon.phone.core.Incoming
import app.neon.phone.core.TailscaleHint
import app.neon.phone.core.LinkPolicy
import app.neon.phone.core.NetAction
import app.neon.phone.core.NetTracker
import app.neon.phone.core.NetPolicy
import app.neon.phone.core.RoutePlan
import app.neon.phone.core.Routes
import app.neon.phone.core.Wire
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit
import kotlin.random.Random

/**
 * Foreground service that keeps the outbound WebSocket to the gateway alive (docs/PROTOCOL.md).
 * Reconnects with backoff, drops a silent socket (OkHttp ping + LinkPolicy.WATCHDOG_MS) and the socket of a network that
 * changed or vanished (NetTracker), and retries at once when a network appears.
 */
class GatewayService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var loop: Job? = null
    private val kick = Channel<Unit>(Channel.CONFLATED)
    // pingInterval: OkHttp sends a WebSocket ping every 20 s and fails the socket when the pong does not come back,
    // which is what turns a half-open connection (sleep, network handover) into an onFailure and a reconnect.
    private val http = OkHttpClient.Builder().connectTimeout(10, TimeUnit.SECONDS).readTimeout(0, TimeUnit.SECONDS)
        .pingInterval(LinkPolicy.PING_INTERVAL_S, TimeUnit.SECONDS).build()
    private var netCb: ConnectivityManager.NetworkCallback? = null
    private val nets = NetTracker()
    @Volatile private var activeWs: WebSocket? = null
    private lateinit var router: ToolRouter

    private class Outcome(val code: Int, val authed: Boolean, val note: String?)

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) { stopSelf(); return START_NOT_STICKY }
        createChannel()
        if (!this::router.isInitialized) router = ToolRouter(this, scope)
        ServiceCompat.startForeground(this, NOTIF_ID, notification("Starting"), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        if (loop?.isActive != true) {
            scope.launch { ConnState.info.collect { notify(it) } }
            registerNetworkNudge()
            loop = scope.launch { runLoop() }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        netCb?.let { runCatching { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(it) } }
        if (this::router.isInitialized) router.shutdown()
        scope.cancel()
        ConnState.set(Conn.STOPPED)
        super.onDestroy()
    }

    private suspend fun runLoop() {
        val settings = GatewaySettings(this)
        var attempt = 0
        var plan = RoutePlan(emptyList())
        while (scope.isActive) {
            // Tailscale first, then the home LAN, then the public HTTPS route; a failed route moves straight on to the next.
            val routes = Routes.candidates(settings.baseUrl, settings.fallbackUrls)
            if (!settings.paired || routes.isEmpty()) { ConnState.set(Conn.STOPPED, "Not paired"); stopSelf(); return }
            if (plan.routes != routes) plan = RoutePlan(routes)
            val base = plan.current()
            val label = Routes.label(base)
            ConnState.set(Conn.CONNECTING, label + if (attempt > 0) ", attempt ${attempt + 1}" else "")
            ConnLog.add(this, "connecting via $label ($base)")
            val out = connectOnce(settings, base, label)
            ConnLog.add(this, "$label: ${if (out.authed) "session ended" else "failed"}: ${out.note ?: "closed (${out.code})"}")
            if (label == "Tailscale") {   // tell the user why the tailnet route is not in use, before the fallback routes are tried
                val hint = TailscaleHint.message(tailscaleFailed = !out.authed, vpnActive = vpnActive())
                ConnState.setHint(hint ?: "")
                if (hint != null) ConnLog.add(this, "hint: $hint")
            }
            if (out.code == 4401) { ConnState.set(Conn.REJECTED, "Gateway refused this device (revoked or unknown). Re-pair."); return }
            if (out.code == 4426) { ConnState.set(Conn.REJECTED, "Protocol version not supported by the gateway. Update the app."); return }
            if (out.authed) { plan.onConnected(); attempt = 0 }
            else if (!plan.onFailed()) { delay(300); continue }   // not every route has failed yet: try the next one at once
            else attempt++                                          // a whole pass failed: back off before the next pass
            val wait = Backoff.delayMs(attempt, Random.nextDouble())
            ConnState.set(Conn.WAITING, "${out.note ?: "closed (${out.code})"}; retry in ${wait / 1000}s")
            withTimeoutOrNull(wait) { kick.receive() }
        }
    }

    private suspend fun connectOnce(settings: GatewaySettings, base: String, label: String): Outcome {
        val deviceId = settings.deviceId!!
        val done = CompletableDeferred<Outcome>()
        val authed = java.util.concurrent.atomic.AtomicBoolean(false)
        val lastRx = java.util.concurrent.atomic.AtomicLong(SystemClock.elapsedRealtime())
        val version = runCatching { packageManager.getPackageInfo(packageName, 0).versionName }.getOrNull() ?: "0"

        val ws = http.newWebSocket(Request.Builder().url(NetPolicy.deviceUrl(base)).build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                lastRx.set(SystemClock.elapsedRealtime())
                nets.linkOpened()
                ConnState.set(Conn.AUTHENTICATING)
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                lastRx.set(SystemClock.elapsedRealtime())
                when (val m = Wire.parse(text)) {
                    is Incoming.Challenge -> webSocket.send(
                        Handshake.hello(m.nonce, deviceId, version, router.capabilities) { DeviceKey.sign(it) }
                    )
                    is Incoming.Ready -> { authed.set(true); AskBus.attach { webSocket.send(it) }; ConnState.set(Conn.CONNECTED, "via $label"); ConnLog.add(this@GatewayService, "connected via $label") }
                    is Incoming.Answer, is Incoming.Transcript, is Incoming.Speech, is Incoming.EndOfSpeech -> AskBus.deliver(m)
                    is Incoming.Ping -> webSocket.send(Wire.pong(m.t))
                    is Incoming.Call -> scope.launch { webSocket.send(router.handle(m)) }
                    is Incoming.Approval -> ApprovalHub.show(applicationContext, m.card)
                    is Incoming.ApprovalCancel -> ApprovalHub.cancel(applicationContext, m.askId)
                    is Incoming.DecisionResult -> ApprovalHub.onResult(applicationContext, m)
                    is Incoming.Bye -> webSocket.close(1000, "bye")
                    is Incoming.Unknown -> {}
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(1000, null) }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { AskBus.detach(); nets.linkClosed(); done.complete(Outcome(code, authed.get(), "closed ($code${if (reason.isNotEmpty()) " $reason" else ""})")) }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                AskBus.detach(); nets.linkClosed()
                done.complete(Outcome(-1, authed.get(), listOfNotNull(response?.let { "HTTP ${it.code}" }, t.javaClass.simpleName, t.message).joinToString(": ").take(140)))
            }
        })
        activeWs = ws
        val watchdog = scope.launch {
            while (isActive) {
                delay(LinkPolicy.WATCHDOG_CHECK_MS)
                if (LinkPolicy.isStale(SystemClock.elapsedRealtime(), lastRx.get())) {
                    done.complete(Outcome(-1, authed.get(), "no data for ${LinkPolicy.WATCHDOG_MS / 1000}s"))
                    break
                }
            }
        }
        try { return done.await() } finally { AskBus.detach(); nets.linkClosed(); watchdog.cancel(); activeWs = null; ws.cancel() }
    }

    /** True when the phone has any VPN up (Tailscale runs as one); the hint then says "on but can't reach" instead of "looks off". */
    private fun vpnActive(): Boolean = runCatching {
        val cm = getSystemService(ConnectivityManager::class.java)
        cm.allNetworks.any { cm.getNetworkCapabilities(it)?.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN) == true }
    }.getOrDefault(false)

    private fun registerNetworkNudge() {
        val cm = getSystemService(ConnectivityManager::class.java)
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = act(nets.onAvailable(network.networkHandle))
            override fun onLost(network: Network) = act(nets.onLost(network.networkHandle))

            // KICK: offline, retry now instead of waiting out the backoff. RESET: the live socket was opened on a
            // network that changed or vanished and is probably half-open, so drop it and reconnect at once.
            private fun act(a: NetAction) {
                when (a) {
                    NetAction.NONE -> {}
                    NetAction.KICK -> kick.trySend(Unit)
                    NetAction.RESET -> { activeWs?.cancel(); kick.trySend(Unit) }
                }
            }
        }
        netCb = cb
        runCatching { cm.registerDefaultNetworkCallback(cb) }
    }

    private fun createChannel() {
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "Gateway connection", NotificationManager.IMPORTANCE_LOW)
        )
    }

    private fun notification(text: String): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 1, Intent(this, GatewayService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(app.neon.phone.R.drawable.ic_notif_service)
            .setContentTitle("Phone Assistant").setContentText(text)
            .setContentIntent(open).addAction(0, "Disconnect", stop)
            .setOngoing(true).setOnlyAlertOnce(true).build()
    }

    private fun notify(i: ConnInfo) {
        val label = when (i.state) {
            Conn.CONNECTED -> "Connected to gateway"
            Conn.CONNECTING -> "Connecting"
            Conn.AUTHENTICATING -> "Authenticating"
            Conn.WAITING -> "Offline, retrying"
            Conn.REJECTED -> "Rejected: re-pair"
            Conn.STOPPED -> "Stopped"
        }
        val text = if (i.hint.isNotEmpty() && (i.state == Conn.CONNECTED || i.state == Conn.WAITING || i.state == Conn.CONNECTING)) "$label. ${i.hint}" else label
        getSystemService(NotificationManager::class.java).notify(NOTIF_ID, notification(text))
    }

    companion object {
        const val ACTION_STOP = "app.neon.phone.STOP"
        private const val CHANNEL = "gateway"
        private const val NOTIF_ID = 1

        fun start(context: Context) =
            context.startForegroundService(Intent(context, GatewayService::class.java))

        fun stop(context: Context) = context.stopService(Intent(context, GatewayService::class.java))
    }
}
