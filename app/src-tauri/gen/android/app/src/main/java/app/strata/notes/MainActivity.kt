package app.strata.notes

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.MotionEvent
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
    // Android hands the pen over once per frame: a panel idling at 60 Hz halves the points in a fast curve.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val d = display
      val now = d?.mode
      val best = d?.supportedModes
        ?.filter { now == null || (it.physicalWidth == now.physicalWidth && it.physicalHeight == now.physicalHeight) }
        ?.maxByOrNull { it.refreshRate }
      if (best != null) window.attributes = window.attributes.apply { preferredDisplayModeId = best.modeId }
    }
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
    }.filter { it.scheme == "content" || it.scheme == "file" } // strata:// links go to the deep-link plugin
    // Keep read/write access past this activity instance where the provider allows it.
    val rw = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
    for (u in uris) {
      runCatching { contentResolver.takePersistableUriPermission(u, rw) }
        .recoverCatching { contentResolver.takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
    }
    synchronized(pending) { pending += uris.map(Uri::toString) }
    return uris.isNotEmpty()
  }

  /**
   * The S Pen side button held on the glass arrives as BUTTON_STYLUS_PRIMARY, which the WebView
   * doesn't pass to the page (button flags on a touch are dropped; older Samsung firmware used its
   * own actions 211-213, also dropped). The tool type does get through, so such events are re-issued
   * as TOOL_TYPE_ERASER: the page sees a pen with buttons & 32 and, on Android, treats it as the side
   * button (erase or lasso per the "pen button" setting; S Pens have no eraser end).
   */
  override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
    val action = when (ev.actionMasked) {
      SPEN_DOWN -> MotionEvent.ACTION_DOWN
      SPEN_UP -> MotionEvent.ACTION_UP
      SPEN_MOVE -> MotionEvent.ACTION_MOVE
      else -> null
    }
    if (ev.getToolType(0) == MotionEvent.TOOL_TYPE_STYLUS) clickPending = false // touched down: not a hover click
    // Every digitizer sample as it comes, not one per frame (the WebView passes them on as coalesced events).
    if (ev.actionMasked == MotionEvent.ACTION_DOWN && ev.getToolType(0) == MotionEvent.TOOL_TYPE_STYLUS && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R)
      webView?.requestUnbufferedDispatch(ev)
    val barrel = ev.getToolType(0) == MotionEvent.TOOL_TYPE_STYLUS && (ev.buttonState and MotionEvent.BUTTON_STYLUS_PRIMARY) != 0
    if (action == null && !barrel) return super.dispatchTouchEvent(ev)
    val fixed = withAction(ev, action ?: ev.action, ev.buttonState or MotionEvent.BUTTON_STYLUS_PRIMARY, MotionEvent.TOOL_TYPE_ERASER)
    return try { super.dispatchTouchEvent(fixed) } finally { fixed.recycle() }
  }

  private var hoverButtons = 0
  /** The side button went down while hovering and the pen hasn't touched the glass since. */
  private var clickPending = false

  /**
   * A side-button click while the S Pen hovers loses its button flag on the way into the page too.
   * Tell the page directly on release: 'strata-pen-button' at the pen's position in CSS pixels (it
   * opens the tool wheel when that option is on). Holding the button and touching down erases
   * instead, so a press followed by a touch never counts as a click.
   */
  override fun dispatchGenericMotionEvent(ev: MotionEvent): Boolean {
    if (ev.getToolType(0) == MotionEvent.TOOL_TYPE_STYLUS && ev.isFromSource(android.view.InputDevice.SOURCE_STYLUS)) {
      val pressed = ev.buttonState and MotionEvent.BUTTON_STYLUS_PRIMARY
      if (pressed != 0 && hoverButtons == 0) clickPending = true
      if (pressed == 0 && hoverButtons != 0 && clickPending) webView?.let { wv ->
        val at = IntArray(2).also(wv::getLocationInWindow)
        val d = resources.displayMetrics.density
        val x = (ev.x - at[0]) / d
        val y = (ev.y - at[1]) / d
        wv.post { wv.evaluateJavascript("window.dispatchEvent(new CustomEvent('strata-pen-button',{detail:{x:$x,y:$y}}))", null) }
      }
      if (pressed == 0) clickPending = false
      // Kept across hover exit (Android exits hover as the pen touches down), so lifting the pen
      // with the button still held after an erase isn't a fresh press.
      hoverButtons = pressed
    }
    return super.dispatchGenericMotionEvent(ev)
  }

  inner class Bridge {
    /** Called from the page on start and on 'strata-intent'; returns and clears the queue as a JSON array. */
    @JavascriptInterface
    fun take(): String = synchronized(pending) { JSONArray(pending).toString().also { pending.clear() } }

    /** The wallpaper colour (Material You) as "#light|#dark" accents, or "" before Android 12. */
    @JavascriptInterface
    fun accent(): String {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return ""
      val hex = { id: Int -> "#%06X".format(0xFFFFFF and getColor(id)) }
      return hex(android.R.color.system_accent1_600) + "|" + hex(android.R.color.system_accent1_200)
    }
  }
}

private const val SPEN_DOWN = 211
private const val SPEN_UP = 212
private const val SPEN_MOVE = 213

/** A copy of [ev] (with its batched history) under another action, button state and stylus tool type. */
private fun withAction(ev: MotionEvent, action: Int, buttons: Int, stylusTool: Int): MotionEvent {
  val n = ev.pointerCount
  val props = Array(n) {
    MotionEvent.PointerProperties().also { p ->
      ev.getPointerProperties(it, p)
      if (p.toolType == MotionEvent.TOOL_TYPE_STYLUS) p.toolType = stylusTool
    }
  }
  val coords = { h: Int -> Array(n) { i -> MotionEvent.PointerCoords().also { c -> if (h < 0) ev.getPointerCoords(i, c) else ev.getHistoricalPointerCoords(i, h, c) } } }
  val first = if (ev.historySize > 0) 0 else -1
  val out = MotionEvent.obtain(
    ev.downTime, if (first < 0) ev.eventTime else ev.getHistoricalEventTime(0), action, n, props, coords(first),
    ev.metaState, buttons, ev.xPrecision, ev.yPrecision, ev.deviceId, ev.edgeFlags, ev.source, ev.flags,
  )
  for (h in 1 until ev.historySize) out.addBatch(ev.getHistoricalEventTime(h), coords(h), ev.metaState)
  if (first >= 0) out.addBatch(ev.eventTime, coords(-1), ev.metaState)
  return out
}

@Suppress("DEPRECATION")
private inline fun <reified T> Intent.extra(name: String): T? =
  if (Build.VERSION.SDK_INT >= 33) getParcelableExtra(name, T::class.java) else getParcelableExtra(name) as? T

@Suppress("DEPRECATION")
private inline fun <reified T : android.os.Parcelable> Intent.extraList(name: String): List<T> =
  (if (Build.VERSION.SDK_INT >= 33) getParcelableArrayListExtra(name, T::class.java) else getParcelableArrayListExtra(name)) ?: emptyList()
