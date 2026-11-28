package app.neon.phone.net

import android.content.Context
import app.neon.phone.core.PairPlan

/** A finished pairing, saved the same way whether it came from Neon's "Pair this phone" or from the typed form. */
object Pairing {
    /** `worked` is the address that answered; every other address given or tried stays as a backup route (PairPlan.fallbacks). Neon's address
     *  from the gateway is used only when the app has none yet: one the person chose is never replaced. */
    fun save(ctx: Context, worked: String, p: PairClient.Paired, name: String, inputs: List<String>) {
        val s = GatewaySettings(ctx)
        s.baseUrl = worked
        s.deviceId = p.deviceId
        s.deviceName = name
        s.fallbackUrls = PairPlan.fallbacks(worked, inputs, p.fallbackUrls)
        if (s.shellUrl.isNullOrBlank()) p.neonUrl?.let { s.shellUrl = it; s.signInUrl = null }
        s.enabled = true
    }
}
