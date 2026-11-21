package app.neon.phone.core

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ScreenShareTest {
    @Test fun scalesTheLongSideDownKeepingTheShape() {
        assertEquals(895 to 1920, ScreenShare.targetSize(1440, 3088))
        assertEquals(1920 to 895, ScreenShare.targetSize(3088, 1440))
    }
    @Test fun neverEnlargesOrReturnsZero() {
        assertEquals(800 to 600, ScreenShare.targetSize(800, 600))
        assertEquals(1 to 1, ScreenShare.targetSize(0, 0))
        assertEquals(1 to 1920, ScreenShare.targetSize(1, 100000))
    }
    @Test fun imageFramesAreNumberedAndFitTheFrameLimit() {
        val bytes = ByteArray(Wire.IMAGE_CHUNK * 2 + 5) { it.toByte() }
        val frames = Wire.imageFrames("img1", "image/jpeg", bytes).map { JSONObject(it) }
        assertEquals(3, frames.size)
        assertEquals(listOf(0, 1, 2), frames.map { it.getInt("seq") })
        assertEquals(listOf(false, false, true), frames.map { it.getBoolean("last") })
        assertTrue(frames.all { it.getString("type") == "image" && it.getString("id") == "img1" })
        assertTrue(Wire.imageFrames("i", "image/jpeg", bytes).all { it.toByteArray().size < 262144 })
        val joined = frames.flatMap { java.util.Base64.getDecoder().decode(it.getString("data")).toList() }
        assertArrayEquals(bytes, joined.toByteArray())
        assertEquals(1, Wire.imageFrames("e", "image/jpeg", ByteArray(0)).size)
    }
    @Test fun askAndAudioCarryTheImageIdOnlyWhenThereIsOne() {
        assertFalse(JSONObject(Wire.ask("a", "hi")).has("image"))
        assertEquals("s1", JSONObject(Wire.ask("a", "hi", false, "s1")).getString("image"))
        assertFalse(JSONObject(Wire.audio("t", 0, 16000, ByteArray(2), false)).has("image"))
        assertEquals("s1", JSONObject(Wire.audio("t", 3, 16000, ByteArray(0), true, "s1")).getString("image"))
    }
}
