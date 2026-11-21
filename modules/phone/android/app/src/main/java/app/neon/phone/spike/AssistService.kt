package app.neon.phone.spike

import android.service.voice.VoiceInteractionService

class AssistService : VoiceInteractionService() {
    override fun onReady() {
        super.onReady()
        SpikeLog.add(this, "service: onReady (we are the active voice interaction service)")
    }

    override fun onShutdown() {
        SpikeLog.add(this, "service: onShutdown")
        super.onShutdown()
    }

    override fun onLaunchVoiceAssistFromKeyguard() {
        SpikeLog.add(this, "service: onLaunchVoiceAssistFromKeyguard")
        super.onLaunchVoiceAssistFromKeyguard()
    }
}
