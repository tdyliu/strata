package app.strata.updater

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File

@InvokeArg
class InstallArgs {
  lateinit var path: String
}

/** Update installs for the sideloaded app: the system shows its own confirmation, which is the one tap. */
@TauriPlugin
class UpdaterPlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun metered(invoke: Invoke) {
    val cm = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    val ret = JSObject()
    ret.put("value", cm.isActiveNetworkMetered)
    invoke.resolve(ret)
  }

  @Command
  fun install(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(InstallArgs::class.java)
      val ret = JSObject()
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.packageManager.canRequestPackageInstalls()) {
        activity.startActivity(
          Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.packageName))
        )
        ret.put("needsPermission", true)
        invoke.resolve(ret)
        return
      }
      val file = File(args.path)
      val installer = activity.packageManager.packageInstaller
      val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
      params.setSize(file.length())
      val id = installer.createSession(params)
      installer.openSession(id).use { session ->
        file.inputStream().use { input ->
          session.openWrite("strata.apk", 0, file.length()).use { out ->
            input.copyTo(out)
            session.fsync(out)
          }
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or
          (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
        val intent = Intent(activity, InstallReceiver::class.java)
        session.commit(PendingIntent.getBroadcast(activity, id, intent, flags).intentSender)
      }
      ret.put("needsPermission", false)
      invoke.resolve(ret)
    } catch (e: Exception) {
      invoke.reject(e.message ?: "couldn't start the install")
    }
  }
}

/** PackageInstaller reports here; a pending user action is the system's confirmation screen. */
class InstallReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
    if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
      @Suppress("DEPRECATION")
      val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
      confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(confirm)
    } else {
      Log.i("StrataUpdater", "install status $status: ${intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)}")
    }
  }
}
