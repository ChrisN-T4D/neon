package app.neon.phone.net

import app.neon.phone.core.NetPolicy
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

object PairClient {
    private val http = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS).readTimeout(10, TimeUnit.SECONDS).build()

    /** Returns the gateway-assigned device_id, or throws IllegalStateException with a user-readable message. */
    /** What pairing gives back: the device id, and (from a Neon gateway) Neon's web address and the backup routes to the gateway. */
    data class Paired(val deviceId: String, val neonUrl: String?, val fallbackUrls: List<String>)

    suspend fun pair(base: String, code: String, deviceName: String): Paired = withContext(Dispatchers.IO) {
        DeviceKey.ensure()
        val body = JSONObject().put("code", code.trim()).put("device_name", deviceName)
            .put("public_key_pem", DeviceKey.publicKeyPem()).toString()
        val req = Request.Builder().url(NetPolicy.pairUrl(base))
            .post(body.toRequestBody("application/json".toMediaType())).build()
        try {
            http.newCall(req).execute().use { r ->
                when (r.code) {
                    200 -> JSONObject(r.body!!.string()).let { j ->
                        val neon = j.optString("neon_url", "").takeIf { it.startsWith("https://") }
                        val fb = j.optJSONArray("fallback_urls")?.let { a -> (0 until a.length()).map { a.optString(it) } }?.mapNotNull(NetPolicy::normalizeBase) ?: emptyList()
                        Paired(j.getString("device_id"), neon, fb)
                    }
                    403 -> error("Code rejected (wrong, expired or already used)")
                    429 -> error("Too many attempts; wait a few minutes")
                    else -> error("Gateway answered HTTP ${r.code}")
                }
            }
        } catch (e: java.io.IOException) {
            error("Cannot reach the gateway: ${e.message}")
        }
    }
}
