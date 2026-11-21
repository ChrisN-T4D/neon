package app.neon.phone.core

import org.junit.Assert.*
import org.junit.Test

class CropMathTest {
    // a 1000 x 2000 screenshot shown in a 500 x 1200 view: scale 0.5 (height 1000), centred with 100 px above and below, none at the sides
    private val fit = CropMath.fit(500, 1200, 1000, 2000)

    @Test fun fitCentresWithoutDistortion() {
        assertEquals(0.5f, fit.scale, 0.0001f); assertEquals(0f, fit.left, 0.0001f); assertEquals(100f, fit.top, 0.0001f)
    }
    @Test fun dragMapsToScreenshotPixels() {
        assertArrayEquals(intArrayOf(100, 400, 600, 1400), CropMath.toBitmapRect(50f, 300f, 300f, 800f, fit, 1000, 2000, 40f))
    }
    @Test fun dragDirectionDoesNotMatter() {
        assertArrayEquals(CropMath.toBitmapRect(50f, 300f, 300f, 800f, fit, 1000, 2000, 40f), CropMath.toBitmapRect(300f, 800f, 50f, 300f, fit, 1000, 2000, 40f))
    }
    @Test fun dragOutsideTheImageIsClamped() {
        assertArrayEquals(intArrayOf(0, 0, 1000, 2000), CropMath.toBitmapRect(-50f, -50f, 900f, 1500f, fit, 1000, 2000, 40f))
    }
    @Test fun aTapOrWobbleSelectsNothing() {
        assertNull(CropMath.toBitmapRect(100f, 100f, 110f, 108f, fit, 1000, 2000, 40f))
        assertNull(CropMath.toBitmapRect(100f, 300f, 400f, 310f, fit, 1000, 2000, 40f))   // wide but flat
    }
    @Test fun aDragEntirelyOutsideTheImageSelectsNothing() {
        assertNull(CropMath.toBitmapRect(10f, 5f, 400f, 90f, fit, 1000, 2000, 40f))  // inside the letterbox above the image
    }
    @Test fun degenerateSizesAreSafe() {
        assertNull(CropMath.toBitmapRect(0f, 0f, 100f, 100f, CropMath.fit(0, 0, 0, 0), 0, 0, 10f))
    }
}
