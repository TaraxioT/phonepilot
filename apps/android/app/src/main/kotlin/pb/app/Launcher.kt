package pb.app

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import pb.core.LaunchApp

/**
 * Opens apps for launch_req. The list is the launcher's own (MAIN/LAUNCHER activities, visible through the manifest's
 * `<queries>` entry), read fresh on every request so newly installed apps count.
 */
object Launcher {
    private const val TAG = "Launcher"

    fun apps(ctx: Context): List<LaunchApp> {
        val pm = ctx.packageManager
        val main = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val found = if (Build.VERSION.SDK_INT >= 33) pm.queryIntentActivities(main, PackageManager.ResolveInfoFlags.of(0))
        else @Suppress("DEPRECATION") pm.queryIntentActivities(main, 0)
        return found.map { LaunchApp(it.loadLabel(pm).toString(), it.activityInfo.packageName) }
    }

    /**
     * Starts [pkg]'s launch activity. Android 10+ blocks activity starts from the background, but an app whose
     * AccessibilityService is bound by the system is exempt, so the start goes through [TreeService] when it runs.
     * Without it the start comes from [fallback] and Android may drop it silently while PhoneBridge is not on screen.
     * False when the package has no launch intent or the start throws.
     */
    fun start(fallback: Context, pkg: String): Boolean {
        val tree = TreeService.instance
        val ctx: Context = tree ?: fallback
        val intent = ctx.packageManager.getLaunchIntentForPackage(pkg)
            ?: run { Log.w(TAG, "no launch intent for $pkg"); return false }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
        if (tree == null) Log.w(TAG, "accessibility service off: starting $pkg without the background-start exemption")
        return runCatching { ctx.startActivity(intent) }
            .onFailure { Log.w(TAG, "start $pkg failed", it) }
            .isSuccess
    }
}
