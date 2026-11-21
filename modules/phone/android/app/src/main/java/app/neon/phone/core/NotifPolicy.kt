package app.neon.phone.core

import org.json.JSONArray
import org.json.JSONObject

data class NotifRecord(val pkg: String, val title: String, val text: String, val ts: Long)

/** Selection and redaction rules for `phone.read_notifications`. */
object NotifPolicy {
    const val MAX_STORED = 50
    const val MAX_FIELD = 500

    // Messaging, SMS and mail bodies are never handed to a remote agent; only "something arrived" is reported.
    private val MESSAGING = setOf(
        "com.whatsapp", "com.whatsapp.w4b", "org.telegram.messenger", "org.thoughtcrime.securesms", "com.discord",
        "com.google.android.apps.messaging", "com.samsung.android.messaging", "com.facebook.orca", "com.google.android.gm",
        "com.microsoft.office.outlook", "com.android.mms", "com.android.email",
    )

    fun isSensitive(pkg: String) = Tools.isDeniedPackage(pkg) || pkg in MESSAGING

    /** Newest first, filtered by time and package, capped at [limit] (1..20). */
    fun select(records: List<NotifRecord>, limit: Int, sinceTs: Long, packages: Set<String>?): List<NotifRecord> =
        records.asSequence()
            .filter { it.ts > sinceTs && (packages == null || it.pkg in packages) }
            .sortedByDescending { it.ts }
            .take(limit.coerceIn(1, 20)).toList()

    fun toJson(r: NotifRecord): JSONObject =
        if (isSensitive(r.pkg)) JSONObject().put("package", r.pkg).put("ts", r.ts).put("redacted", true)
        else JSONObject().put("package", r.pkg).put("title", r.title.take(MAX_FIELD)).put("text", r.text.take(MAX_FIELD)).put("ts", r.ts)

    fun query(records: List<NotifRecord>, args: JSONObject): JSONArray {
        val pk = args.optJSONArray("packages")?.let { a -> (0 until a.length()).map { a.getString(it) }.toSet() }
        val out = JSONArray()
        select(records, args.optInt("limit", 20), args.optLong("since_ts", 0L), pk).forEach { out.put(toJson(it)) }
        return out
    }
}
