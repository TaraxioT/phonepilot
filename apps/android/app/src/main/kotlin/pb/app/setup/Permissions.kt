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

/** One row on the permissions screen. Either runtime permissions to request, or a settings screen to open. */
data class PermissionRow(
    val id: Id,
    val title: String,
    val why: String,
    val required: Boolean,
    /** null = we can't read it (vendor settings); the row shows "Check" instead of a tick. */
    val granted: Boolean?,
    val runtime: List<String> = emptyList(),
    val intent: Intent? = null,
    val tip: String? = null,
) {
    enum class Id { NEARBY, NOTIFICATIONS, BATTERY, BACKGROUND_POWER, LAYOUT }
}

/** One step of the one-press permission chain: a runtime dialog, or a system screen the user comes back from. */
sealed interface Ask {
    data class Runtime(val perms: List<String>) : Ask
    /** [intents] are tried in order until one opens. [onOpened] records a setting the app can't read back. */
    data class Screen(val id: PermissionRow.Id, val intents: List<Intent>, val onOpened: (() -> Unit)? = null) : Ask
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

    /** Nothing optional left to ask: battery unrestricted, background power seen (if the phone has it), layout on. */
    fun optionalGranted(ctx: Context, store: SetupStore) =
        batteryUnrestricted(ctx) && (store.backgroundPowerOpened || backgroundPowerIntent(ctx) == null) && layoutEnabled(ctx)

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
     * What one "Allow" press asks, back to back: nearby devices + notifications in one runtime request, then battery,
     * then the vivo/iQOO background-power page (only where it exists), then this app's accessibility page. Only what
     * isn't granted yet. [optional] = false on a second press: the user already answered the optional ones once.
     */
    fun chain(ctx: Context, store: SetupStore, optional: Boolean): List<Ask> = buildList {
        val runtime = buildList {
            if (!nearbyGranted(ctx)) addAll(nearbyRuntime())
            if (Build.VERSION.SDK_INT >= 33 && !notificationsGranted(ctx)) add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (runtime.isNotEmpty()) add(Ask.Runtime(runtime))
        if (Build.VERSION.SDK_INT < 33 && !notificationsGranted(ctx)) {
            add(Ask.Screen(PermissionRow.Id.NOTIFICATIONS, listOf(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName))))
        }
        if (!optional) return@buildList
        if (!batteryUnrestricted(ctx)) add(Ask.Screen(PermissionRow.Id.BATTERY, listOf(batteryIntent(ctx))))
        if (!store.backgroundPowerOpened) backgroundPowerIntent(ctx)?.let {
            add(Ask.Screen(PermissionRow.Id.BACKGROUND_POWER, listOf(it)) { store.backgroundPowerOpened = true })
        }
        if (!layoutEnabled(ctx)) add(Ask.Screen(PermissionRow.Id.LAYOUT, accessibilityIntents(ctx)))
    }

    fun rows(ctx: Context, store: SetupStore): List<PermissionRow> = buildList {
        add(PermissionRow(PermissionRow.Id.NEARBY, "Nearby devices", "Find your board and talk to it over Bluetooth.", true,
            nearbyGranted(ctx), runtime = nearbyRuntime()))
        add(PermissionRow(PermissionRow.Id.NOTIFICATIONS, "Notifications", "Shows when screen sharing is on, and lets you resume it if it stops.", true,
            notificationsGranted(ctx), runtime = if (Build.VERSION.SDK_INT >= 33) listOf(Manifest.permission.POST_NOTIFICATIONS) else emptyList(),
            intent = if (Build.VERSION.SDK_INT >= 33) null else Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)))
        add(PermissionRow(PermissionRow.Id.BATTERY, "Battery unrestricted", "Stops Android from pausing screen sharing to save battery.", false,
            batteryUnrestricted(ctx), intent = batteryIntent(ctx)))
        backgroundPowerIntent(ctx)?.let {
            add(PermissionRow(PermissionRow.Id.BACKGROUND_POWER, "Background power", "On iQOO and vivo phones, set PhoneBridge to \"Allow background power usage\".", false,
                if (store.backgroundPowerOpened) true else null, intent = it,
                tip = "This opens the list of all apps: find PhoneBridge and choose \"Allow background power usage\". PhoneBridge can't read this setting, so it can't tick it for you."))
        }
        add(PermissionRow(PermissionRow.Id.LAYOUT, "Read the screen layout", if (Build.VERSION.SDK_INT >= 30) "Recommended. Takes the screenshots, so no screen sharing is needed, and lets the agent read button labels. It never taps."
            else "Recommended. Lets the agent read button labels, not just pixels. Read-only: it never taps.", false,
            layoutEnabled(ctx), intent = accessibilityIntents(ctx).first(),
            tip = "If PhoneBridge is greyed out there: open App info → ⋮ → Allow restricted settings, then try again."))
    }
}
