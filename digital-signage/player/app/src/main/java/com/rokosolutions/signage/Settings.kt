package com.rokosolutions.signage

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.rokosolutions.signage.core.Screen
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Small things the box remembers. The device token is encrypted with a key that stays in Android's key store. */
class Settings(context: Context) {
    private val prefs = context.getSharedPreferences("player", Context.MODE_PRIVATE)

    var screen: Screen?
        get() = prefs.getString("screen", null)?.let { runCatching { Screen.fromJson(JSONObject(it)) }.getOrNull() }
        set(value) { prefs.edit().putString("screen", value?.toJson()?.toString()).apply() }

    /** Someone chose "Close the player", so it must not come back until the box starts or the app is opened. */
    var closedByPerson: Boolean
        get() = prefs.getBoolean("closed", false)
        set(value) { prefs.edit().putBoolean("closed", value).commit() }

    /** For a TV that is mounted with its other side up. */
    var upsideDown: Boolean
        get() = prefs.getBoolean("upsideDown", false)
        set(value) { prefs.edit().putBoolean("upsideDown", value).apply() }

    var askedToStartAlone: Boolean
        get() = prefs.getBoolean("askedToStartAlone", false)
        set(value) { prefs.edit().putBoolean("askedToStartAlone", value).apply() }

    /** Why the app last crashed, until the panel has been told. */
    var crash: String?
        get() = prefs.getString("crash", null)
        set(value) { prefs.edit().putString("crash", value).commit() }

    /** Times of the last crashes, so an app that keeps crashing waits longer before it starts again. */
    var crashTimes: List<Long>
        get() = prefs.getString("crashTimes", "")!!.split(",").mapNotNull { it.toLongOrNull() }
        set(value) { prefs.edit().putString("crashTimes", value.takeLast(5).joinToString(",")).commit() }

    fun saveToken(token: String) {
        // Some cheap boxes ship a broken key store. Then the token is kept in the app's private storage only.
        val saved = runCatching {
            val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, key()) }
            val sealed = "k:" + encode(cipher.iv) + ":" + encode(cipher.doFinal(token.toByteArray()))
            check(open(sealed) == token)
            sealed
        }.getOrElse { "p:$token" }
        prefs.edit().putString("token", saved).commit()
    }

    fun readToken(): String? {
        val saved = prefs.getString("token", null) ?: return null
        // Right after a start the key store is sometimes not ready yet.
        repeat(5) { attempt ->
            runCatching { return open(saved) }
            Thread.sleep(200L * (attempt + 1))
        }
        return null
    }

    fun forgetScreen() {
        prefs.edit().remove("token").remove("screen").remove("upsideDown").commit()
    }

    private fun open(saved: String): String {
        if (saved.startsWith("p:")) return saved.drop(2)
        val (_, iv, data) = saved.split(":")
        val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, decode(iv))) }
        return String(cipher.doFinal(decode(data)))
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey("device-token", null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder("device-token", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        }.generateKey()
    }

    private fun encode(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP)
    private fun decode(text: String) = Base64.decode(text, Base64.NO_WRAP)

    private companion object { const val CIPHER = "AES/GCM/NoPadding" }
}
