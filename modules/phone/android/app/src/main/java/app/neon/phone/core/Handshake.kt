package app.neon.phone.core

import java.util.Base64

/** Challenge-response from docs/PROTOCOL.md section 2: sig = ECDSA-SHA256(key, nonce_bytes || device_id_utf8), DER, base64. */
object Handshake {
    fun signedPayload(nonceB64: String, deviceId: String): ByteArray =
        Base64.getDecoder().decode(nonceB64) + deviceId.toByteArray(Charsets.UTF_8)

    fun hello(
        nonceB64: String, deviceId: String, appVersion: String, capabilities: List<String>,
        sign: (ByteArray) -> ByteArray,
    ): String {
        val sig = Base64.getEncoder().encodeToString(sign(signedPayload(nonceB64, deviceId)))
        return Wire.hello(deviceId, appVersion, capabilities, sig)
    }

    /** X.509 SubjectPublicKeyInfo DER (what Android Keystore returns) -> PEM the gateway loads. */
    fun publicKeyPem(der: ByteArray): String =
        "-----BEGIN PUBLIC KEY-----\n" +
            Base64.getMimeEncoder(64, "\n".toByteArray()).encodeToString(der) +
            "\n-----END PUBLIC KEY-----\n"
}
