package app.neon.phone.ui

import androidx.compose.ui.graphics.Color
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.pow

/**
 * Neon is dark-only (NeonTheme always uses the dark scheme and Theme.Neon is a dark parent with no day variant), so the
 * system light/dark setting cannot change these colours. These checks guard the palette that every line of text uses.
 */
class NeonContrastTest {
    private fun lin(c: Int): Double { val v = c / 255.0; return if (v <= 0.03928) v / 12.92 else ((v + 0.055) / 1.055).pow(2.4) }
    private fun lum(argb: Int) = 0.2126 * lin((argb shr 16) and 0xFF) + 0.7152 * lin((argb shr 8) and 0xFF) + 0.0722 * lin(argb and 0xFF)
    private fun contrast(a: Int, b: Int): Double { val x = lum(a); val y = lum(b); return (maxOf(x, y) + 0.05) / (minOf(x, y) + 0.05) }

    @Test fun textColoursReadOnEveryBackground() {
        val backgrounds = mapOf("BG" to Neon.BG, "PANEL" to Neon.PANEL, "PANEL2" to Neon.PANEL2)
        // Body text (INK, MUTED), outlined-button text (PRIMARY), errors (CORAL) must reach WCAG AA (4.5:1) on all of them.
        val text = mapOf("INK" to Neon.INK, "MUTED" to Neon.MUTED, "PRIMARY" to Neon.PRIMARY, "CORAL" to Neon.CORAL)
        for ((bn, bg) in backgrounds) for ((tn, fg) in text) {
            val c = contrast(fg, bg)
            assertTrue("$tn on $bn is only %.2f:1".format(c), c >= 4.5)
        }
    }

    @Test fun mainTextIsHighContrast() {
        assertTrue(contrast(Neon.INK, Neon.BG) >= 7.0)
    }

    @Test fun schemeUsesLightTextOnDarkSurfaces() {
        val s = neonColorScheme()
        assertEquals(Color(Neon.INK), s.onBackground)
        assertEquals(Color(Neon.INK), s.onSurface)
        assertEquals(Color(Neon.MUTED), s.onSurfaceVariant)
        // The default content colour Compose falls back to when nothing sets one is black: that is the bug this guards against.
        assertTrue(contrast(Neon.INK, Neon.BG) > contrast(0xFF000000.toInt(), Neon.BG))
    }
}
