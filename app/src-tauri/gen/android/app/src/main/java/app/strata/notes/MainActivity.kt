package app.strata.notes

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import org.json.JSONArray

class MainActivity : TauriActivity() {
  /** content:// URIs from "Open with" and "Share to", waiting for the page to take them. */
  private val pending = mutableListOf<String>()
  private var webView: WebView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    // Debug builds expose the WebView to chrome://inspect and scripts/measure-latency.mjs.
    if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
    super.onCreate(savedInstanceState)
    if (savedInstanceState == null) queue(intent)
  }

  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    webView.addJavascriptInterface(Bridge(), "StrataIntent")
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    if (queue(intent)) webView?.post {
      webView?.evaluateJavascript("window.dispatchEvent(new Event('strata-intent'))", null)
    }
  }

  private fun queue(intent: Intent?): Boolean {
    val uris = when (intent?.action) {
      Intent.ACTION_VIEW -> listOfNotNull(intent.data)
      Intent.ACTION_SEND -> listOfNotNull(intent.extra<Uri>(Intent.EXTRA_STREAM))
      Intent.ACTION_SEND_MULTIPLE -> intent.extraList<Uri>(Intent.EXTRA_STREAM)
      else -> emptyList()
    }
    // Keep read/write access past this activity instance where the provider allows it.
    val rw = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
    for (u in uris) {
      runCatching { contentResolver.takePersistableUriPermission(u, rw) }
        .recoverCatching { contentResolver.takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
    }
    synchronized(pending) { pending += uris.map(Uri::toString) }
    return uris.isNotEmpty()
  }

  inner class Bridge {
    /** Called from the page on start and on 'strata-intent'; returns and clears the queue as a JSON array. */
    @JavascriptInterface
    fun take(): String = synchronized(pending) { JSONArray(pending).toString().also { pending.clear() } }
  }
}

@Suppress("DEPRECATION")
private inline fun <reified T> Intent.extra(name: String): T? =
  if (Build.VERSION.SDK_INT >= 33) getParcelableExtra(name, T::class.java) else getParcelableExtra(name) as? T

@Suppress("DEPRECATION")
private inline fun <reified T : android.os.Parcelable> Intent.extraList(name: String): List<T> =
  (if (Build.VERSION.SDK_INT >= 33) getParcelableArrayListExtra(name, T::class.java) else getParcelableArrayListExtra(name)) ?: emptyList()
