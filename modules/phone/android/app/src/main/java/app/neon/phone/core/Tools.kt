package app.neon.phone.core

import org.json.JSONObject

/**
 * The app's own copy of the tool rules (docs/PROTOCOL.md sections 4-5). The gateway validates too; this is defense in
 * depth: the stricter tier wins and unknown tools or extra arguments are refused.
 */
object Tools {
    const val NOTIFY = "phone.notify"
    const val SPEAK = "phone.speak"
    const val RING = "phone.ring"
    const val TORCH = "phone.torch"
    const val LAUNCH_APP = "phone.launch_app"
    const val SET_TIMER = "phone.set_timer"
    const val SET_ALARM = "phone.set_alarm"
    const val BATTERY = "phone.battery"

    /** Tools this build can execute (advertised in `hello.capabilities`). */
    const val READ_NOTIFICATIONS = "phone.read_notifications"
    val implemented: List<String> = listOf(NOTIFY, SPEAK, RING, TORCH, LAUNCH_APP, SET_TIMER, SET_ALARM, BATTERY, READ_NOTIFICATIONS)

    /** Minimum tier enforced by the app regardless of what the gateway says. */
    private val floor = mapOf(
        NOTIFY to "auto", SPEAK to "auto", RING to "auto", TORCH to "auto", LAUNCH_APP to "auto", SET_TIMER to "auto", SET_ALARM to "auto", BATTERY to "auto",
        "phone.location" to "auto", "phone.clipboard_get" to "confirm", "phone.read_notifications" to "confirm",
        "phone.send_sms" to "confirm", "phone.screen_context" to "confirm",
    )

    fun isKnown(tool: String) = tool in floor
    fun isImplemented(tool: String) = tool in implemented

    private fun rank(t: String) = when (t) { "auto" -> 0; "confirm" -> 1; else -> 2 }

    /** The stricter of the app's floor and the tier the gateway asked for; unknown tier strings count as `never`. */
    fun effectiveTier(tool: String, gatewayTier: String): String {
        val f = floor[tool] ?: return "never"
        val g = if (gatewayTier == "auto" || gatewayTier == "confirm") gatewayTier else "never"
        return if (rank(f) >= rank(g)) f else g
    }

    private val CHANNEL = Regex("^[a-z0-9_-]{1,32}$")
    private val LANG = Regex("^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$")
    private val PACKAGE = Regex("^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+$")
    val ALLOWED_URI_SCHEMES = setOf("https", "http", "geo", "google.navigation")

    /** Returns an error message, or null when the arguments are valid for [tool]. */
    fun validate(tool: String, args: JSONObject): String? {
        fun extra(allowed: Set<String>): String? =
            args.keys().asSequence().firstOrNull { it !in allowed }?.let { "unknown argument '$it'" }
        fun str(k: String, max: Int, required: Boolean): String? {
            if (!args.has(k)) return if (required) "'$k' is required" else null
            val v = args.get(k)
            if (v !is String) return "'$k' must be a string"
            if (required && v.isBlank()) return "'$k' must not be empty"
            if (v.length > max) return "'$k' is longer than $max characters"
            return null
        }
        return when (tool) {
            Tools.NOTIFY -> extra(setOf("text", "title", "channel")) ?: str("text", 2000, true) ?: str("title", 200, false)
                ?: if (args.has("channel") && !(args.get("channel").let { it is String && CHANNEL.matches(it) })) "'channel' must match [a-z0-9_-]{1,32}" else null
            Tools.SPEAK -> extra(setOf("text", "lang")) ?: str("text", 500, true)
                ?: if (args.has("lang") && !(args.get("lang").let { it is String && LANG.matches(it) })) "'lang' must be a language tag like en or en-US" else null
            Tools.RING -> extra(setOf("seconds", "override_silent")) ?: run {
                val s = if (args.has("seconds")) args.get("seconds") else 20
                when {
                    s !is Int && s !is Long -> "'seconds' must be an integer"
                    (s as Number).toLong() !in 1..60 -> "'seconds' must be 1-60"
                    args.has("override_silent") && args.get("override_silent") !is Boolean -> "'override_silent' must be a boolean"
                    else -> null
                }
            }
            Tools.TORCH -> extra(setOf("state")) ?: when (args.opt("state")) {
                "on", "off", "toggle" -> null
                else -> "'state' must be on, off or toggle"
            }
            Tools.LAUNCH_APP -> extra(setOf("package", "uri")) ?: run {
                val hasP = args.has("package"); val hasU = args.has("uri")
                when {
                    hasP == hasU -> "give exactly one of 'package' or 'uri'"
                    hasP -> args.get("package").let { if (it is String && PACKAGE.matches(it) && it.length <= 255) null else "'package' is not a valid package name" }
                    else -> str("uri", 2000, true) ?: if (uriScheme(args.getString("uri")) in ALLOWED_URI_SCHEMES) null
                        else "uri scheme not allowed (allowed: ${ALLOWED_URI_SCHEMES.sorted().joinToString()})"
                }
            }
            Tools.SET_TIMER -> extra(setOf("seconds", "label")) ?: run {
                val seconds = args.opt("seconds")
                when {
                    seconds !is Int && seconds !is Long -> "'seconds' must be an integer"
                    (seconds as Number).toLong() !in 1..86400 -> "'seconds' must be 1-86400"
                    else -> str("label", 100, false)
                }
            }
            Tools.SET_ALARM -> extra(setOf("hour", "minute", "label")) ?: run {
                val hour = args.opt("hour"); val minute = args.opt("minute")
                when {
                    hour !is Int && hour !is Long -> "'hour' must be an integer"
                    (hour as Number).toLong() !in 0..23 -> "'hour' must be 0-23"
                    minute !is Int && minute !is Long -> "'minute' must be an integer"
                    (minute as Number).toLong() !in 0..59 -> "'minute' must be 0-59"
                    else -> str("label", 100, false)
                }
            }
            Tools.BATTERY -> extra(emptySet())
            Tools.READ_NOTIFICATIONS -> extra(setOf("limit", "since_ts", "packages")) ?: run {
                val l = args.opt("limit"); val st = args.opt("since_ts"); val pk = args.opt("packages")
                when {
                    args.has("limit") && !((l is Int || l is Long) && (l as Number).toLong() in 1..20) -> "'limit' must be an integer 1-20"
                    args.has("since_ts") && !((st is Int || st is Long) && (st as Number).toLong() >= 0) -> "'since_ts' must be a non-negative integer (epoch milliseconds)"
                    args.has("packages") && !(pk is org.json.JSONArray && pk.length() <= 20 &&
                        (0 until pk.length()).all { i -> pk.opt(i).let { it is String && PACKAGE.matches(it) } }) -> "'packages' must be an array of at most 20 package names"
                    else -> null
                }
            }
            else -> "unknown tool"
        }
    }

    fun uriScheme(uri: String): String? =
        Regex("^([A-Za-z][A-Za-z0-9+.-]*):").find(uri.trim())?.groupValues?.get(1)?.lowercase()

    // Packages launch_app must never open (password managers, payments, banking, system settings).
    private val DENY_EXACT = setOf(
        "com.x8bit.bitwarden", "com.bitwarden.authenticator", "com.lastpass.lpandroid", "com.agilebits.onepassword",
        "com.onepassword.android", "org.keepassdroid", "keepass2android.keepass2android", "com.google.android.apps.authenticator2",
        "com.beemdevelopment.aegis", "com.google.android.apps.walletnfcrel", "com.samsung.android.spay",
        "com.samsung.android.samsungpass", "com.paypal.android.p2pmobile", "com.venmo", "com.squareup.cash",
        "com.chase.sig.android", "com.infonow.bofa", "com.wf.wellsfargomobile", "com.usaa.mobile.android.usaa",
        "com.coinbase.android", "app.neon.phone",
    )
    private val DENY_PREFIX = listOf("com.android.settings", "com.samsung.android.settings", "com.android.vending.billing")

    fun isDeniedPackage(pkg: String): Boolean = pkg in DENY_EXACT || DENY_PREFIX.any { pkg == it || pkg.startsWith("$it.") }
}
