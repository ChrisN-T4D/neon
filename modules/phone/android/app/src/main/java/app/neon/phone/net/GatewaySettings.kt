package app.neon.phone.net

import android.content.Context
import app.neon.phone.core.Routes

/** Non-secret pairing state. The only credential is the Keystore key, which never leaves the device. */
class GatewaySettings(context: Context) {
    private val p = context.applicationContext.getSharedPreferences("gateway", Context.MODE_PRIVATE)

    var baseUrl: String? get() = p.getString("base_url", null); set(v) = p.edit().putString("base_url", v).apply()
    var deviceId: String? get() = p.getString("device_id", null); set(v) = p.edit().putString("device_id", v).apply()
    var deviceName: String? get() = p.getString("device_name", null); set(v) = p.edit().putString("device_name", v).apply()
    /** Where the app's Home web view loads the Neon shell from (null = the default in HomeActivity). */
    var shellUrl: String? get() = p.getString("shell_url", null); set(v) = p.edit().putString("shell_url", v).apply()
    /** The sign-in server (Authelia) the person confirmed for that Neon, as an HTTPS origin; its pages may open inside the app. Null = not confirmed yet. */
    var signInUrl: String? get() = p.getString("sign_in_url", null); set(v) = p.edit().putString("sign_in_url", v).apply()
    /** User wants the connection kept up (service started on app open). */
    var enabled: Boolean get() = p.getBoolean("enabled", false); set(v) = p.edit().putBoolean("enabled", v).apply()

    /** Backup routes tried after baseUrl (home LAN, then the public HTTPS route). Existing pairings get the defaults without re-pairing. */
    var fallbackUrls: List<String>
        get() = p.getString("fallback_urls", null)?.lines()?.filter { it.isNotBlank() } ?: Routes.DEFAULT_FALLBACKS
        set(v) = p.edit().putString("fallback_urls", v.joinToString("\n")).apply()

    val paired: Boolean get() = deviceId != null && baseUrl != null && DeviceKey.exists()

    fun clear() { p.edit().clear().apply(); DeviceKey.delete() }
}
