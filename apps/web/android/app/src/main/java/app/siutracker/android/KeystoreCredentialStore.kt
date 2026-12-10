package app.siutracker.android

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal data class StoredSecretsPayload(
    val password: String,
    val rawKeyB64: String?,
)

/**
 * Stores sync credentials encrypted under an Android Keystore AES-256-GCM key for `local` mode,
 * or strictly in process RAM for `session` mode (wiping any persisted ciphertext immediately).
 * Excluded from Android Auto Backup via backup_rules.xml and data_extraction_rules.xml.
 */
internal object KeystoreCredentialStore {
    private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
    private const val KEY_ALIAS = "siutracker_sync_secrets_v1"
    private const val PREFS_NAME = "siutracker_keystore_prefs"
    private const val FIELD_IV = "iv"
    private const val FIELD_CT = "ct"
    private const val GCM_TAG_BITS = 128

    private val sessionSecrets = HashMap<String, StoredSecretsPayload>()

    private fun normalizeSlot(raw: String?): String =
        if (raw == "ai") "ai" else "sync"

    private fun ivKey(slot: String): String = if (slot == "sync") FIELD_IV else "${slot}_$FIELD_IV"

    private fun ctKey(slot: String): String = if (slot == "sync") FIELD_CT else "${slot}_$FIELD_CT"

    @Synchronized
    fun load(context: Context, mode: String, slot: String = "sync"): StoredSecretsPayload? {
        val keySlot = normalizeSlot(slot)
        if (mode == "session") {
            return sessionSecrets[keySlot]
        }
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val ivB64 = prefs.getString(ivKey(keySlot), null) ?: return null
        val ctB64 = prefs.getString(ctKey(keySlot), null) ?: return null
        return try {
            val key = getOrCreateKey()
            val iv = Base64.decode(ivB64, Base64.NO_WRAP)
            val ct = Base64.decode(ctB64, Base64.NO_WRAP)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
            val plain = String(cipher.doFinal(ct), StandardCharsets.UTF_8)
            val json = JSONObject(plain)
            val password = json.optString("password", "")
            val rawKey = if (json.isNull("rawKeyB64")) null else json.optString("rawKeyB64", "").ifEmpty { null }
            StoredSecretsPayload(password = password, rawKeyB64 = rawKey)
        } catch (_: Exception) {
            null
        }
    }

    @Synchronized
    fun save(context: Context, mode: String, secrets: StoredSecretsPayload, slot: String = "sync") {
        val keySlot = normalizeSlot(slot)
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (mode == "session") {
            sessionSecrets[keySlot] = secrets
            prefs.edit().remove(ivKey(keySlot)).remove(ctKey(keySlot)).apply()
            return
        }
        sessionSecrets.remove(keySlot)
        val json = JSONObject().apply {
            put("password", secrets.password)
            if (secrets.rawKeyB64 != null) put("rawKeyB64", secrets.rawKeyB64)
            else put("rawKeyB64", JSONObject.NULL)
        }
        val key = getOrCreateKey()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val ct = cipher.doFinal(json.toString().toByteArray(StandardCharsets.UTF_8))
        val iv = cipher.iv
        prefs.edit()
            .putString(ivKey(keySlot), Base64.encodeToString(iv, Base64.NO_WRAP))
            .putString(ctKey(keySlot), Base64.encodeToString(ct, Base64.NO_WRAP))
            .apply()
    }

    @Synchronized
    fun clear(context: Context, slot: String = "sync") {
        val keySlot = normalizeSlot(slot)
        sessionSecrets.remove(keySlot)
        context.applicationContext
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .remove(ivKey(keySlot))
            .remove(ctKey(keySlot))
            .apply()
    }

    private fun getOrCreateKey(): SecretKey {
        val keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
        val existing = keyStore.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }
}
