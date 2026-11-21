package app.neon.phone.core

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ToolsTest {
    private fun v(tool: String, json: String) = Tools.validate(tool, JSONObject(json))

    @Test fun stricterTierWins() {
        assertEquals("auto", Tools.effectiveTier(Tools.RING, "auto"))
        assertEquals("confirm", Tools.effectiveTier(Tools.RING, "confirm"))
        assertEquals("confirm", Tools.effectiveTier("phone.read_notifications", "auto")) // gateway cannot loosen the floor
        assertEquals("never", Tools.effectiveTier("phone.nuke", "auto"))
        assertEquals("never", Tools.effectiveTier(Tools.RING, "bogus"))
    }

    @Test fun notifyAndSpeak() {
        assertNull(v(Tools.NOTIFY, """{"text":"hi","title":"t","channel":"agent"}"""))
        assertNotNull(v(Tools.NOTIFY, """{"title":"t"}"""))
        assertNotNull(v(Tools.NOTIFY, """{"text":"hi","extra":1}"""))
        assertNotNull(v(Tools.NOTIFY, """{"text":"hi","channel":"Bad Channel"}"""))
        assertNotNull(v(Tools.NOTIFY, """{"text":5}"""))
        assertNull(v(Tools.SPEAK, """{"text":"hello","lang":"en-US"}"""))
        assertNotNull(v(Tools.SPEAK, """{"text":"${"x".repeat(501)}"}"""))
        assertNotNull(v(Tools.SPEAK, """{"text":"  "}"""))
        assertNotNull(v(Tools.SPEAK, """{"text":"a","lang":"en_US"}"""))
    }

    @Test fun ringTorchBattery() {
        assertNull(v(Tools.RING, "{}")); assertNull(v(Tools.RING, """{"seconds":60,"override_silent":false}"""))
        assertNotNull(v(Tools.RING, """{"seconds":61}""")); assertNotNull(v(Tools.RING, """{"seconds":0}"""))
        assertNotNull(v(Tools.RING, """{"seconds":2.5}""")); assertNotNull(v(Tools.RING, """{"seconds":"5"}"""))
        assertNotNull(v(Tools.RING, """{"override_silent":"yes"}"""))
        assertNull(v(Tools.TORCH, """{"state":"toggle"}""")); assertNotNull(v(Tools.TORCH, "{}"))
        assertNotNull(v(Tools.TORCH, """{"state":"blink"}"""))
        assertNull(v(Tools.BATTERY, "{}")); assertNotNull(v(Tools.BATTERY, """{"x":1}"""))
    }

    @Test fun launchApp() {
        assertNull(v(Tools.LAUNCH_APP, """{"package":"com.google.android.apps.maps"}"""))
        assertNull(v(Tools.LAUNCH_APP, """{"uri":"https://example.com/x"}"""))
        assertNull(v(Tools.LAUNCH_APP, """{"uri":"geo:0,0?q=pizza"}"""))
        assertNotNull(v(Tools.LAUNCH_APP, "{}"))
        assertNotNull(v(Tools.LAUNCH_APP, """{"package":"a.b","uri":"https://x"}"""))
        assertNotNull(v(Tools.LAUNCH_APP, """{"package":"not a package"}"""))
        for (bad in listOf("intent://x#Intent;end", "file:///sdcard/x", "content://x", "tel:123", "javascript:alert(1)", "sms:1"))
            assertNotNull(bad, v(Tools.LAUNCH_APP, JSONObject().put("uri", bad).toString()))
    }

    @Test fun denyList() {
        assertTrue(Tools.isDeniedPackage("com.x8bit.bitwarden"))
        assertTrue(Tools.isDeniedPackage("com.android.settings"))
        assertTrue(Tools.isDeniedPackage("com.android.settings.intelligence"))
        assertFalse(Tools.isDeniedPackage("com.android.settingsx"))
        assertFalse(Tools.isDeniedPackage("com.google.android.apps.maps"))
    }

    @Test fun unknownToolFails() {
        assertEquals("unknown tool", v("phone.nuke", "{}"))
        assertFalse(Tools.isImplemented("phone.send_sms")); assertTrue(Tools.isKnown("phone.send_sms"))
    }
}
