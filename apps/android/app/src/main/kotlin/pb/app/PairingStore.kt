package pb.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import pb.core.PairingPayload
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * This phone's link: the server origin and the phone's id in plain prefs; the phone token encrypted with a
 * non-exportable Android Keystore AES key. Links saved by older versions (origin + rig id) still load: the token is
 * what counts, and the phone id is filled in from GET /app/status (`you`).
 */
class PairingStore(context: Context) {
    private val prefs = context.getSharedPreferences("pairing", Context.MODE_PRIVATE)

    @Volatile private var cached: PairingPayload? = null

    fun load(): PairingPayload? {
        cached?.let { return it }
        val origin = prefs.getString(K_ORIGIN, null) ?: return null
        val sealed = prefs.getString(K_TOKEN, null) ?: return null
        val token = runCatching { open(sealed) }.getOrNull() ?: return null
        return PairingPayload(origin, prefs.getString(K_PHONE, null), token).also { cached = it }
    }

    fun save(p: PairingPayload) {
        prefs.edit().clear().putString(K_ORIGIN, p.origin).putString(K_PHONE, p.phoneId).putString(K_TOKEN, seal(p.token)).apply()
        cached = p
    }

    /** The phone's id, learned from the server (`you`) for a link that didn't carry it. */
    fun savePhoneId(id: String) {
        val p = load() ?: return
        if (p.phoneId == id) return
        prefs.edit().putString(K_PHONE, id).apply()
        cached = p.copy(phoneId = id)
    }

    fun clear() { cached = null; prefs.edit().clear().apply() }

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (ks.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return gen.generateKey()
    }

    private fun seal(plain: String): String {
        val c = Cipher.getInstance(TRANSFORM).apply { init(Cipher.ENCRYPT_MODE, key()) }
        val out = c.iv + c.doFinal(plain.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(out, Base64.NO_WRAP)
    }

    private fun open(sealed: String): String {
        val raw = Base64.decode(sealed, Base64.NO_WRAP)
        val c = Cipher.getInstance(TRANSFORM)
        c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw, 0, IV_LEN))
        return String(c.doFinal(raw, IV_LEN, raw.size - IV_LEN), Charsets.UTF_8)
    }

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val ALIAS = "phonebridge.token"
        const val TRANSFORM = "AES/GCM/NoPadding"
        const val IV_LEN = 12
        const val K_ORIGIN = "origin"
        const val K_PHONE = "phone"
        const val K_TOKEN = "token"
    }
}
