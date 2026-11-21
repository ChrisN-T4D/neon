package app.neon.phone.ui

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.LayerDrawable
import android.provider.Settings
import android.view.View
import android.widget.Button
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color

/** Neon's palette (the same values as the shell's web theme), as ARGB ints for views and Colors for Compose. */
object Neon {
    const val BG = 0xFF0E1118.toInt()
    const val PANEL = 0xFF121827.toInt()
    const val PANEL2 = 0xFF171E30.toInt()
    const val LINE = 0xFF262F47.toInt()
    const val INK = 0xFFEEF1F9.toInt()
    const val MUTED = 0xFF9AA3BD.toInt()
    const val CYAN = 0xFF13D9FF.toInt()
    const val VIOLET = 0xFF8B5CF6.toInt()
    const val MAGENTA = 0xFFE254C7.toInt()
    const val PRIMARY = 0xFF6A7CF4.toInt()
    const val AMBER = 0xFFFFB53D.toInt()
    const val GREEN = 0xFF3EE0B0.toInt()
    const val CORAL = 0xFFFF6B57.toInt()
    val BRAND = intArrayOf(0xFF5B7CF6.toInt(), VIOLET, 0xFFC25BD8.toInt())
    val EDGE = intArrayOf(CYAN, VIOLET, MAGENTA)

    fun dp(ctx: Context, v: Int) = (v * ctx.resources.displayMetrics.density)

    /** Which sprite sheet matches what the sheet's status line says. */
    fun stateFor(status: CharSequence?): String {
        val s = status?.toString()?.trim()?.lowercase().orEmpty()
        return when {
            s.isEmpty() || s.startsWith("via ") -> "idle"
            s.startsWith("listening") -> "listening"
            s.startsWith("speaking") -> "speaking"
            s == "done" -> "done"
            s.startsWith("thinking") || s.startsWith("working") || s == "…" || s.startsWith("still") -> "thinking"
            s.startsWith("not connected") || s.contains("went wrong") || s.contains("isn't available") || s.contains("no speech") || s.startsWith("allow the microphone") -> "error"
            else -> "idle" // "Didn't catch that" and similar: nothing is happening, so Neon rests
        }
    }

    /** A rounded fill, optionally outlined. */
    fun pill(ctx: Context, fill: Int, stroke: Int? = null, radiusDp: Int = 14): GradientDrawable = GradientDrawable().apply {
        setColor(fill); cornerRadius = dp(ctx, radiusDp)
        if (stroke != null) setStroke(dp(ctx, 1).toInt().coerceAtLeast(1), stroke)
    }

    /** The brand gradient as a button fill. */
    fun brandFill(ctx: Context, radiusDp: Int = 14): GradientDrawable = GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT, BRAND).apply { cornerRadius = dp(ctx, radiusDp) }

    /** A panel with a cyan to violet to magenta edge; `topOnly` rounds just the top corners (a bottom sheet). */
    fun edged(ctx: Context, fill: Int, radiusDp: Int, topOnly: Boolean = false, edgeDp: Int = 2): LayerDrawable {
        fun radii(r: Float) = if (topOnly) floatArrayOf(r, r, r, r, 0f, 0f, 0f, 0f) else FloatArray(8) { r }
        val outer = GradientDrawable(GradientDrawable.Orientation.TL_BR, EDGE).apply { cornerRadii = radii(dp(ctx, radiusDp)) }
        val inner = GradientDrawable().apply { setColor(fill); cornerRadii = radii((dp(ctx, radiusDp) - dp(ctx, edgeDp)).coerceAtLeast(0f)) }
        return LayerDrawable(arrayOf(outer, inner)).apply { val e = dp(ctx, edgeDp).toInt(); setLayerInset(1, e, e, e, if (topOnly) 0 else e) }
    }

    /** One button language: primary is the brand gradient, everything else an outlined pill. */
    fun styleButton(b: Button, primary: Boolean = false) {
        val ctx = b.context
        b.isAllCaps = false; b.stateListAnimator = null; b.minHeight = 0; b.minimumHeight = 0; b.minWidth = 0; b.minimumWidth = 0
        b.setPadding(dp(ctx, 14).toInt(), dp(ctx, 8).toInt(), dp(ctx, 14).toInt(), dp(ctx, 8).toInt())
        b.setTextColor(INK)
        b.background = if (primary) brandFill(ctx) else pill(ctx, PANEL2, LINE)
    }
}

/** Neon's face: one of the sprite sheets (10 frames of 240x260, the Nova art), animated. Rests on the first frame if the phone has animations turned off. There is no error sheet, so "error" plays the thinking one. */
class SpriteView(ctx: Context, private val heightDp: Int = 44) : View(ctx) {
    private var state = "idle"
    private var frame = 0
    private var bmp: Bitmap? = null
    private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val src = Rect()
    private val dst = Rect()
    private val animate = runCatching { Settings.Global.getFloat(ctx.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) > 0f }.getOrDefault(true)
    private val tick = object : Runnable {
        override fun run() { frame = (frame + 1) % FRAMES; invalidate(); postDelayed(this, 1000L / (FPS[state] ?: 6)) }
    }
    init { contentDescription = "Neon" ; setState("idle") }

    fun setState(s: String) {
        if (s == state && bmp != null) return
        state = if (FPS.containsKey(s)) s else "idle"; frame = 0
        val file = if (state == "error") "thinking" else state
        bmp = cache.getOrPut(file) { context.assets.open("neon/$file.png").use { BitmapFactory.decodeStream(it) } }
        invalidate()
    }

    override fun onMeasure(w: Int, h: Int) {
        val ph = (heightDp * resources.displayMetrics.density).toInt()
        setMeasuredDimension(ph * FW / FH, ph)
    }
    override fun onDraw(c: Canvas) {
        val b = bmp ?: return
        src.set(frame * FW, 0, (frame + 1) * FW, FH); dst.set(0, 0, width, height); c.drawBitmap(b, src, dst, paint)
    }
    override fun onAttachedToWindow() { super.onAttachedToWindow(); if (animate) postDelayed(tick, 1000L / (FPS[state] ?: 6)) }
    override fun onDetachedFromWindow() { removeCallbacks(tick); super.onDetachedFromWindow() }

    companion object {
        private const val FW = 240; private const val FH = 260; private const val FRAMES = 10
        private val FPS = mapOf("idle" to 6, "thinking" to 6, "working" to 8, "writing" to 8, "speaking" to 8, "listening" to 8, "error" to 6, "greet" to 7, "done" to 7)
        private val cache = HashMap<String, Bitmap>()
    }
}

/** Neon's Compose colour scheme. Neon is dark-only (the system light/dark setting does not change it). */
fun neonColorScheme(): ColorScheme = darkColorScheme(
    primary = Color(Neon.PRIMARY), onPrimary = Color.White, secondary = Color(Neon.VIOLET), tertiary = Color(Neon.MAGENTA),
    background = Color(Neon.BG), onBackground = Color(Neon.INK), surface = Color(Neon.PANEL), onSurface = Color(Neon.INK),
    surfaceVariant = Color(Neon.PANEL2), onSurfaceVariant = Color(Neon.MUTED), outline = Color(Neon.LINE), error = Color(Neon.CORAL),
)

/** Compose screens (settings, the confirm prompt) in Neon's dark scheme, with the same soft glow behind them. */
@Composable
fun NeonTheme(content: @Composable () -> Unit) {
    val scheme = neonColorScheme()
    val glow = Brush.radialGradient(listOf(Color(Neon.CYAN).copy(alpha = .16f), Color.Transparent), center = Offset(120f, 0f), radius = 900f)
    val glow2 = Brush.radialGradient(listOf(Color(Neon.VIOLET).copy(alpha = .14f), Color.Transparent), center = Offset(1000f, 0f), radius = 900f)
    // A bare Box does not set the content colour, so every Text fell back to LocalContentColor's default (black) on the dark
    // background. Provide the scheme's onBackground explicitly (Surface/Scaffold would do this, but we draw our own glow).
    MaterialTheme(colorScheme = scheme) {
        Box(Modifier.fillMaxSize().background(Color(Neon.BG)).background(glow).background(glow2)) {
            CompositionLocalProvider(LocalContentColor provides scheme.onBackground) { content() }
        }
    }
}
