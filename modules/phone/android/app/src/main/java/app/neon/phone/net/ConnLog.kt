package app.neon.phone.net

import android.content.Context
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Persistent log of connection attempts and why they ended, shown on the main screen (newest first). */
object ConnLog {
    private const val PREFS = "conn_log"
    private const val KEY = "lines"
    private const val MAX = 120

    @Synchronized
    fun add(context: Context, msg: String) {
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val ts = SimpleDateFormat("MM-dd HH:mm:ss", Locale.US).format(Date())
        val lines = (prefs.getString(KEY, "") ?: "").lines().filter { it.isNotBlank() }.toMutableList()
        lines.add("$ts $msg")
        prefs.edit().putString(KEY, lines.takeLast(MAX).joinToString("\n")).apply()
    }

    @Synchronized
    fun read(context: Context): String =
        (context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "") ?: "")
            .lines().filter { it.isNotBlank() }.asReversed().joinToString("\n")

    @Synchronized
    fun clear(context: Context) {
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()
    }
}
