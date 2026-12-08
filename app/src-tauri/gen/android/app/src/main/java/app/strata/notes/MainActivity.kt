package app.strata.notes

import android.os.Bundle
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    // Debug builds expose the WebView to chrome://inspect and scripts/measure-latency.mjs.
    if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
    super.onCreate(savedInstanceState)
  }
}
