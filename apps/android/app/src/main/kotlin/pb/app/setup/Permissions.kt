package pb.app.setup

import android.Manifest
import android.annotation.SuppressLint
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.os.Bundle
import android.provider.Settings

/** One step of the one-press permission chain: a runtime dialog, or a system screen the user comes back from. */
sealed interface Ask {
    data class Runtime(val perms: List<String>) : Ask
    /** [intents] are tried in order until one opens. [onOpened] records a setting the app can't read back. */
    data class Screen(val intents: List<Intent>, val onOpened: (() -> Unit)? = null) : Ask
}

object Permissions {
    const val IQOO_BACKGROUND_POWER = "com.iqoo.powersaving.battery.high.power.jump"
    /** Settings.ACTION_ACCESSIBILITY_DETAILS_SETTINGS (@SystemApi, so not in the SDK; some builds let apps open it). */
    private const val ACCESSIBILITY_DETAILS = "android.settings.ACCESSIBILITY_DETAILS_SETTINGS"
    private const val TREE_SERVICE = "pb.app.TreeService"

    fun nearbyRuntime(): List<String> =
        if (Build.VERSION.SDK_INT >= 31) listOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
        else listOf(Manifest.permission.ACCESS_FINE_LOCATION)

    fun has(ctx: Context, perms: List<String>) = perms.all { ctx.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }

    fun nearbyGranted(ctx: Context) = has(ctx, nearbyRuntime())

    fun notificationsGranted(ctx: Context): Boolean =
        if (Build.VERSION.SDK_INT >= 33) has(ctx, listOf(Manifest.permission.POST_NOTIFICATIONS))
        else ctx.getSystemService(android.app.NotificationManager::class.java).areNotificationsEnabled()

    fun batteryUnrestricted(ctx: Context) = ctx.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(ctx.packageName)

    fun layoutEnabled(ctx: Context): Boolean {
        val enabled = Settings.Secure.getString(ctx.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: return false
        val me = ComponentName(ctx, TREE_SERVICE)
        return enabled.split(':').any { ComponentName.unflattenFromString(it) == me }
    }

    /** The iQOO/vivo "high background power" screen, if this phone has it. */
    fun backgroundPowerIntent(ctx: Context): Intent? {
        val i = Intent(IQOO_BACKGROUND_POWER).putExtra("packageName", ctx.packageName)
        return if (ctx.packageManager.resolveActivity(i, 0) != null) i else null
    }

    fun appDetails(ctx: Context) = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${ctx.packageName}"))

    fun requiredGranted(ctx: Context) = nearbyGranted(ctx) && notificationsGranted(ctx)

    /** Nothing optional left to ask: battery unrestricted, background power seen (if the phone has it). */
    fun optionalGranted(ctx: Context, store: SetupStore) =
        batteryUnrestricted(ctx) && (store.backgroundPowerOpened || backgroundPowerIntent(ctx) == null)

    /**
     * This app's accessibility service page, most direct first: the service's own details page (where the platform
     * lets apps open it), then the accessibility list scrolled to and highlighting PhoneBridge, then the plain list.
     */
    fun accessibilityIntents(ctx: Context): List<Intent> {
        val me = ComponentName(ctx, TREE_SERVICE).flattenToString()
        val details = Intent(ACCESSIBILITY_DETAILS).putExtra(Intent.EXTRA_COMPONENT_NAME, me)
        // Settings' "highlight this preference" extras: the list opens scrolled to PhoneBridge.
        val highlighted = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
            .putExtra(":settings:fragment_args_key", me)
            .putExtra(":settings:show_fragment_args", Bundle().apply { putString(":settings:fragment_args_key", me) })
        return listOfNotNull(details.takeIf { ctx.packageManager.resolveActivity(it, 0) != null }, highlighted, Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
    }

    @SuppressLint("BatteryLife")
    private fun batteryIntent(ctx: Context) = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${ctx.packageName}"))

    /**
     * What one "Allow" press asks, back to back: nearby devices (to find the Clicker) + notifications in one runtime
     * request, then battery, then the vivo/iQOO background-power page (only where it exists). Only what isn't granted
     * yet. [optional] = false on a second press: the user already answered the optional ones once. The accessibility
     * service is its own step ("Let the AI see the screen").
     */
    fun chain(ctx: Context, store: SetupStore, optional: Boolean): List<Ask> = buildList {
        val runtime = buildList {
            if (!nearbyGranted(ctx)) addAll(nearbyRuntime())
            if (Build.VERSION.SDK_INT >= 33 && !notificationsGranted(ctx)) add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (runtime.isNotEmpty()) add(Ask.Runtime(runtime))
        if (Build.VERSION.SDK_INT < 33 && !notificationsGranted(ctx)) {
            add(Ask.Screen(listOf(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName))))
        }
        if (!optional) return@buildList
        if (!batteryUnrestricted(ctx)) add(Ask.Screen(listOf(batteryIntent(ctx))))
        if (!store.backgroundPowerOpened) backgroundPowerIntent(ctx)?.let {
            add(Ask.Screen(listOf(it)) { store.backgroundPowerOpened = true })
        }
    }
}
