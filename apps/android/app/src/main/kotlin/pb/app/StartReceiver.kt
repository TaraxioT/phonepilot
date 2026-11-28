package pb.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * Brings the phone service back with nobody there: after a restart (BOOT_COMPLETED, which Android sends only after
 * the first unlock, since PhoneBridge is not direct-boot aware) and after an app update (MY_PACKAGE_REPLACED). Both
 * broadcasts allow a foreground service start from the background; specialUse is not among the types Android 15
 * forbids from BOOT_COMPLETED. [CaptureService.sync] starts it only when it should run (linked, and the AI can see
 * the screen); if the accessibility service binds later, [TreeService.onServiceConnected] starts it instead.
 */
class StartReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED -> {
                Log.i("StartReceiver", "${intent.action}: starting the phone service if it should run")
                CaptureService.sync(context)
            }
        }
    }
}
