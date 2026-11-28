package app.neon.phone

import android.Manifest
import android.app.role.RoleManager
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import app.neon.phone.ui.NeonTheme
import app.neon.phone.ui.SpriteView
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import app.neon.phone.core.Routes
import app.neon.phone.net.Conn
import app.neon.phone.net.ConnLog
import app.neon.phone.net.ConnState
import app.neon.phone.net.GatewayService
import app.neon.phone.net.GatewaySettings
import app.neon.phone.net.PairClient
import app.neon.phone.net.Pairing
import app.neon.phone.spike.SpikeLog
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (intent?.action == Intent.ACTION_ASSIST) SpikeLog.add(this, "activity: launched via ACTION_ASSIST")
        setContent { NeonTheme { Screen() } }
        val s = GatewaySettings(this)
        if (s.paired && s.enabled) GatewayService.start(this)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.action == Intent.ACTION_ASSIST) SpikeLog.add(this, "activity: onNewIntent ACTION_ASSIST")
    }
}

@Composable
private fun Screen() {
    val ctx = LocalContext.current
    val settings = remember { GatewaySettings(ctx) }
    val scope = rememberCoroutineScope()
    val conn by ConnState.info.collectAsState()
    var paired by remember { mutableStateOf(settings.paired) }
    var url by remember { mutableStateOf(settings.baseUrl ?: app.neon.phone.BuildConfig.DEFAULT_GATEWAY) }
    var code by remember { mutableStateOf("") }
    var name by remember { mutableStateOf(settings.deviceName ?: Build.MODEL) }
    var msg by remember { mutableStateOf("") }
    var tick by remember { mutableIntStateOf(0) }

    val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val o = LifecycleEventObserver { _, e -> if (e == Lifecycle.Event.ON_RESUME) tick++ }
        lifecycle.addObserver(o); onDispose { lifecycle.removeObserver(o) }
    }
    val notifPerm = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        GatewayService.start(ctx)
    }
    val micPerm = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { tick++ }
    fun connect() {
        settings.enabled = true
        if (Build.VERSION.SDK_INT >= 33) notifPerm.launch(Manifest.permission.POST_NOTIFICATIONS) else GatewayService.start(ctx)
    }

    Column(
        Modifier.verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
            AndroidView(factory = { c -> SpriteView(c, 64).also { it.setState("greet") } })
            Column {
                Text("Neon phone", style = MaterialTheme.typography.headlineSmall)
                Text("Version ${app.neon.phone.BuildConfig.VERSION_NAME}: Neon, this app and your PCs share one version (Neon's Settings > Devices shows them).", fontSize = 12.sp)
            }
        }

        Text("Neon server", style = MaterialTheme.typography.titleMedium)
        @Suppress("UNUSED_EXPRESSION") tick
        val shell = settings.shellUrl ?: HomeActivity.DEFAULT_URL
        Text("Neon: ${shell.ifBlank { "not set yet" }}", fontSize = 12.sp)
        Text("Sign-in server: ${settings.signInUrl ?: "not confirmed yet (the app asks at your first sign-in)"}", fontSize = 12.sp)
        OutlinedButton(onClick = {
            settings.shellUrl = ""; settings.signInUrl = null // blank = ask again on the Neon screen
            ctx.startActivity(Intent(ctx, HomeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK))
        }) { Text("Change Neon server") }

        Text("Phone gateway", style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(top = 12.dp))
        Text("Pairing with your Neon's phone gateway adds voice, phone actions and approval notifications. Text chat works without it.", fontSize = 12.sp)
        if (!paired) {
            Text("Easiest: go back to Neon in this app, tap ⚙ > Neon settings > Devices and tap Pair this phone. Nothing to type.", fontWeight = FontWeight.Bold, fontSize = 13.sp)
            Text("Or pair by hand: in Neon (here or on a computer) open Settings > Devices > Pair your phone > Make a phone code, then enter what it shows within 5 minutes:", fontSize = 12.sp)
            OutlinedTextField(url, { url = it.trim() }, label = { Text("Gateway address") }, placeholder = { Text("http://100.101.102.103:11410") },
                supportingText = { Text("Exactly as Neon shows it. A Tailscale address (100.x) needs Tailscale on; a 192.168.x one needs your home Wi-Fi.") },
                modifier = Modifier.fillMaxWidth(), singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri))
            OutlinedTextField(
                code, { code = it.filter(Char::isDigit).take(8) }, label = { Text("Pairing code (8 digits)") },
                modifier = Modifier.fillMaxWidth(), singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            )
            OutlinedTextField(name, { name = it }, label = { Text("Name for this phone") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
            Button(onClick = {
                if (url.isBlank()) { msg = "Enter the gateway address Neon shows"; return@Button }
                if (code.length != 8) { msg = "Enter the 8-digit code"; return@Button }
                msg = "Pairing..."
                val inputs = listOf(url); val who = name.trim().ifEmpty { Build.MODEL }
                scope.launch {
                    try {
                        val (worked, p) = PairClient.pairAny(inputs, code, who)
                        Pairing.save(ctx, worked, p, who, inputs) // the gateway's backup routes too, so the app carries no install's addresses
                        paired = true; code = ""; msg = "Paired. Now allow the items below (notifications, battery, display over other apps, microphone)."
                        connect()
                    } catch (e: Exception) {
                        msg = if (e is IllegalStateException) e.message ?: "Pairing failed" else "Pairing failed: ${e.javaClass.simpleName}"
                    }
                }
            }) { Text("Pair") }
        } else {
            Text("Paired as ${settings.deviceName} (${settings.deviceId?.take(8)}) at ${settings.baseUrl}")
            Text("Status: ${conn.state}${if (conn.detail.isNotEmpty()) " - ${conn.detail}" else ""}")
            if (conn.hint.isNotEmpty()) Text(conn.hint)
            Text("Routes: ${Routes.candidates(settings.baseUrl, settings.fallbackUrls).joinToString(" > ") { Routes.label(it) }}", fontSize = 12.sp)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (conn.state == Conn.STOPPED || conn.state == Conn.REJECTED) {
                    Button(onClick = { connect() }) { Text("Connect") }
                } else {
                    OutlinedButton(onClick = { settings.enabled = false; GatewayService.stop(ctx) }) { Text("Disconnect") }
                }
                OutlinedButton(onClick = {
                    GatewayService.stop(ctx); settings.enabled = false; settings.clear(); paired = false; msg = "Unpaired"
                }) { Text("Unpair") }
            }
            val pm = ctx.getSystemService(PowerManager::class.java)
            if (!pm.isIgnoringBatteryOptimizations(ctx.packageName)) {
                OutlinedButton(onClick = {
                    ctx.startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${ctx.packageName}")))
                }) { Text("Exempt from battery optimization") }
            } else Text("Battery optimization: exempt", fontSize = 12.sp)
            @Suppress("UNUSED_EXPRESSION") tick
            if (!Settings.canDrawOverlays(ctx)) {
                OutlinedButton(onClick = {
                    ctx.startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${ctx.packageName}")))
                }) { Text("Allow launching apps (display over other apps)") }
            } else Text("Launch apps from background: allowed", fontSize = 12.sp)
            if (!app.neon.phone.tools.NotifStore.isEnabled(ctx)) {
                OutlinedButton(onClick = { ctx.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }) {
                    Text("Allow notification access (for read_notifications)")
                }
            } else Text("Notification access: allowed", fontSize = 12.sp)
            @Suppress("UNUSED_EXPRESSION") tick
            if (ctx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                OutlinedButton(onClick = { micPerm.launch(Manifest.permission.RECORD_AUDIO) }) { Text("Allow the microphone (to talk to the assistant)") }
            } else Text("Microphone: allowed", fontSize = 12.sp)
            Text("Connection log", style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(top = 12.dp))
            OutlinedButton(onClick = { ConnLog.clear(ctx); tick++ }) { Text("Clear connection log") }
            val connLog = remember(conn, tick) { ConnLog.read(ctx) }
            Text(connLog.ifBlank { "(no connection attempts yet)" }, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
        }
        if (msg.isNotEmpty()) Text(msg)

        Text("Assistant", style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(top = 12.dp))
        Button(onClick = { ctx.startActivity(Intent(ctx, app.neon.phone.sheet.AssistActivity::class.java)) }) { Text("Open the assistant sheet") }
        val rm = ctx.getSystemService(RoleManager::class.java)
        @Suppress("UNUSED_EXPRESSION") tick
        Text("role held: ${runCatching { rm.isRoleHeld(RoleManager.ROLE_ASSISTANT) }.getOrDefault(false)}", fontSize = 12.sp)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick = {
                runCatching { ctx.startActivity(Intent(Settings.ACTION_VOICE_INPUT_SETTINGS)) }
            }) { Text("Assistant settings") }
            OutlinedButton(onClick = { SpikeLog.clear(ctx); tick++ }) { Text("Clear log") }
        }
        Text(
            SpikeLog.read(ctx).ifBlank { "(no assist events yet)" }, fontSize = 11.sp, fontFamily = FontFamily.Monospace,
        )
    }
}
