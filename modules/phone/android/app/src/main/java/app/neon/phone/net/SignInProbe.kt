package app.neon.phone.net

import app.neon.phone.core.SignIn
import java.net.HttpURLConnection
import java.net.URL

/** Asks a Neon install where it sends people to sign in, by reading (not following) its sign-in redirect. Blocking: never call it on the main
 *  thread. Null when Neon names no other server or cannot be reached; the person can always type the address instead. Nothing is stored here. */
object SignInProbe {
    fun find(neonBase: String): String? {
        for (path in SignIn.PROBE_PATHS) {
            val c = runCatching { URL(neonBase.trimEnd('/') + path).openConnection() as HttpURLConnection }.getOrNull() ?: continue
            try {
                c.instanceFollowRedirects = false
                c.connectTimeout = 6000
                c.readTimeout = 6000
                c.setRequestProperty("Accept", "text/html")
                if (c.responseCode in 300..399) SignIn.fromRedirect(neonBase, c.getHeaderField("Location"))?.let { return it }
            } catch (e: Exception) {
                // unreachable, refused or a certificate this phone does not trust: try the next path, then give up quietly
            } finally {
                c.disconnect()
            }
        }
        return null
    }
}
