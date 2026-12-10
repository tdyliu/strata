package app.strata.secrets

import android.app.Activity
import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@InvokeArg
class KeyArgs {
  lateinit var key: String
  var value: String? = null
}

/** Values encrypted with a non-exportable AndroidKeyStore key, stored in app-private preferences. */
@TauriPlugin
class SecretsPlugin(private val activity: Activity) : Plugin(activity) {
  private val alias = "strata-secrets"
  private val prefs get() = activity.getSharedPreferences("strata-secrets", Context.MODE_PRIVATE)

  private fun key(): SecretKey {
    val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (ks.getEntry(alias, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
    val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    gen.init(
      KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .build()
    )
    return gen.generateKey()
  }

  @Command
  fun get(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(KeyArgs::class.java)
      val ret = JSObject()
      val stored = prefs.getString(args.key, null)
      if (stored == null) {
        ret.put("found", false)
      } else {
        val (iv, ct) = stored.split(":").map { Base64.decode(it, Base64.NO_WRAP) }
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
        ret.put("found", true)
        ret.put("value", String(c.doFinal(ct), Charsets.UTF_8))
      }
      invoke.resolve(ret)
    } catch (e: Exception) {
      invoke.reject(e.message ?: "couldn't read the secret")
    }
  }

  @Command
  fun set(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(KeyArgs::class.java)
      val c = Cipher.getInstance("AES/GCM/NoPadding")
      c.init(Cipher.ENCRYPT_MODE, key())
      val ct = c.doFinal((args.value ?: "").toByteArray(Charsets.UTF_8))
      val stored = Base64.encodeToString(c.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP)
      prefs.edit().putString(args.key, stored).apply()
      invoke.resolve()
    } catch (e: Exception) {
      invoke.reject(e.message ?: "couldn't store the secret")
    }
  }

  @Command
  fun delete(invoke: Invoke) {
    val args = invoke.parseArgs(KeyArgs::class.java)
    prefs.edit().remove(args.key).apply()
    invoke.resolve()
  }
}
