package app.neon.phone.core

import org.junit.Assert.*
import org.junit.Test
import java.util.Locale

class VoiceBridgeTest {
    @Test fun stateNamesAreTheContractTheDomeCardUses() {
        assertEquals(listOf("idle", "listening", "thinking", "speaking", "error"), VoiceBridge.State.values().map { it.wire })
    }

    @Test fun levelIsClampedToZeroToOneAndRisesWithLoudness() {
        assertEquals(0.0, VoiceBridge.level(0.0), 0.0)
        assertEquals(0.0, VoiceBridge.level(-5.0), 0.0)
        assertEquals(0.0, VoiceBridge.level(Double.NaN), 0.0)
        assertEquals(1.0, VoiceBridge.level(32767.0), 0.0)
        assertTrue(VoiceBridge.level(500.0) in 0.0..1.0)
        assertTrue(VoiceBridge.level(500.0) < VoiceBridge.level(2000.0))
        assertTrue(VoiceBridge.level(2000.0) < VoiceBridge.level(6000.0))
    }

    @Test fun scriptCallsNeonVoiceStateOnlyWhenThePageDefinedIt() {
        val js = VoiceBridge.stateScript(VoiceBridge.State.LISTENING, 0.456)
        assertTrue(js, js.contains("typeof window.neonVoiceState==='function'"))
        assertTrue(js, js.contains("window.neonVoiceState('listening',0.46)"))
        assertTrue(js.startsWith("try{") && js.endsWith("catch(e){}"))
    }

    @Test fun scriptUsesADotDecimalWhateverTheDeviceLocale() {
        val old = Locale.getDefault()
        try {
            Locale.setDefault(Locale.GERMANY)
            assertTrue(VoiceBridge.stateScript(VoiceBridge.State.IDLE, 0.5).contains("('idle',0.50)"))
        } finally { Locale.setDefault(old) }
    }

    @Test fun scriptClampsABadLevel() {
        assertTrue(VoiceBridge.stateScript(VoiceBridge.State.SPEAKING, 7.0).contains("('speaking',1.00)"))
        assertTrue(VoiceBridge.stateScript(VoiceBridge.State.ERROR, Double.NaN).contains("('error',0.00)"))
    }

    @Test fun callAudioModesEndTheSessionButNormalModeDoesNot() {
        assertFalse(VoiceBridge.isCallAudioMode(0)) // MODE_NORMAL
        for (m in 1..4) assertTrue(VoiceBridge.isCallAudioMode(m))
        assertFalse(VoiceBridge.isCallAudioMode(-2)) // MODE_INVALID
    }

    @Test fun stopPhrasesEndAConversationButOrdinaryQuestionsDoNot() {
        for (s in listOf("stop", "Stop.", "goodbye", "That's all", "thats all!", "never mind", "cancel", "stop please")) assertTrue(s, VoiceBridge.isStopPhrase(s))
        for (s in listOf("what's the weather", "don't stop the music", "stopwatch", "")) assertFalse(s, VoiceBridge.isStopPhrase(s))
    }

    @Test fun outputRouteDetectsWiredUsbBluetoothAndBleHeadphones() {
        assertEquals(VoiceBridge.OutputRoute.SPEAKER, VoiceBridge.outputRouteForDeviceTypes(emptyList()))
        assertEquals(VoiceBridge.OutputRoute.SPEAKER, VoiceBridge.outputRouteForDeviceTypes(listOf(1, 2, 24, 27))) // earpiece, speaker, safe speaker, BLE speaker
        for (hp in listOf(3, 4, 7, 8, 11, 22, 23, 26)) {
            assertEquals("type $hp", VoiceBridge.OutputRoute.HEADPHONES, VoiceBridge.outputRouteForDeviceTypes(listOf(2, hp)))
        }
    }

    @Test fun outputRouteScriptCallsWindowCallbackSafely() {
        val hp = VoiceBridge.outputRouteScript(VoiceBridge.OutputRoute.HEADPHONES)
        assertTrue(hp, hp.contains("typeof window.neonVoiceOutputRoute==='function'"))
        assertTrue(hp, hp.contains("window.neonVoiceOutputRoute('headphones')"))
        assertTrue(hp.startsWith("try{") && hp.endsWith("catch(e){}"))
        assertTrue(VoiceBridge.outputRouteScript(VoiceBridge.OutputRoute.SPEAKER).contains("window.neonVoiceOutputRoute('speaker')"))
    }

    @Test fun speechRateIsClampedToWebSpeakerBounds() {
        assertEquals(0.75f, VoiceBridge.clampSpeechRate(0.1f), 0.0f)
        assertEquals(1.5f, VoiceBridge.clampSpeechRate(3.0f), 0.0f)
        assertEquals(1.0f, VoiceBridge.clampSpeechRate(Float.NaN), 0.0f)
        assertEquals(1.0f, VoiceBridge.clampSpeechRate(Float.POSITIVE_INFINITY), 0.0f)
        assertEquals(1.25f, VoiceBridge.clampSpeechRate(1.25f), 0.0f)
    }
}
