package app.neon.phone.net

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import app.neon.phone.core.Handshake
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec

/** Non-exportable ECDSA P-256 key in Android Keystore. The gateway only ever sees the public half. */
object DeviceKey {
    private const val ALIAS = "phone_assistant_device_key"
    private val ks: KeyStore get() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    fun exists(): Boolean = ks.containsAlias(ALIAS)

    fun ensure() {
        if (exists()) return
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").apply {
            initialize(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                    .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .build()
            )
        }.generateKeyPair()
    }

    fun delete() { if (exists()) ks.deleteEntry(ALIAS) }

    fun publicKeyPem(): String = Handshake.publicKeyPem(ks.getCertificate(ALIAS).publicKey.encoded)

    fun sign(data: ByteArray): ByteArray =
        Signature.getInstance("SHA256withECDSA").run {
            initSign(ks.getKey(ALIAS, null) as PrivateKey)
            update(data)
            sign()
        }
}
