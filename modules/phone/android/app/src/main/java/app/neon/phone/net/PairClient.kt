package app.neon.phone.net

import app.neon.phone.core.NetPolicy
import app.neon.phone.core.PairPlan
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
                    403 -> error("The code was not accepted: it is wrong, older than 5 minutes, or already used. Make a new one in Neon (Settings > Devices).")
                    429 -> error("Too many attempts; wait a few minutes")
                    404 -> throw Unreachable("$base answered, but it is not the phone gateway")
                    else -> error("The gateway answered HTTP ${r.code}")
                }
            }
        } catch (e: java.io.IOException) { // includes a TLS error: https typed for a gateway that speaks plain HTTP
            throw Unreachable("Cannot reach the gateway at $base: ${e.message}")
        }
    }

    /** No answer from that address (or not the gateway): the next address may work. */
    class Unreachable(message: String) : IllegalStateException(message)

    /** Tries each address in turn (PairPlan.candidates: an https slip on a home address also tries http) until one answers. A refused code stops
     *  at once. Returns the address that worked and what the gateway gave back; throws IllegalStateException with a plain message. */
    suspend fun pairAny(inputs: List<String>, code: String, deviceName: String): Pair<String, Paired> {
        val bases = PairPlan.candidates(inputs)
        if (bases.isEmpty()) error("Enter the gateway address Neon shows, like http://100.101.102.103:11410")
        val tried = mutableListOf<String>()
        for (b in bases) {
            try { return b to pair(b, code, deviceName) } catch (e: Unreachable) { tried += b }
        }
        error(PairPlan.unreachable(tried))
    }
}
