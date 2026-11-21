package app.neon.phone.spike

import android.content.Context
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** A0 spike: tiny persistent event log so the main screen can show what the system actually did. */
object SpikeLog {
    private const val PREFS = "spike_log"
    private const val KEY = "lines"
    private const val MAX = 80

    @Synchronized
    fun add(context: Context, msg: String) {
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val ts = SimpleDateFormat("HH:mm:ss", Locale.US).format(Date())
        val lines = (prefs.getString(KEY, "") ?: "").lines().filter { it.isNotBlank() }.toMutableList()
        lines.add("$ts $msg")
        prefs.edit().putString(KEY, lines.takeLast(MAX).joinToString("\n")).apply()
    }

    fun read(context: Context): String =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "") ?: ""

    fun clear(context: Context) {
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()
    }
}
