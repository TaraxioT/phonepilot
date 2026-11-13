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

object Permissions {
    const val IQOO_BACKGROUND_POWER = "com.iqoo.powersaving.battery.high.power.jump"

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
        val me = ComponentName(ctx, "pb.app.TreeService")
        return enabled.split(':').any { ComponentName.unflattenFromString(it) == me }
    }

    /** The iQOO/vivo "high background power" screen, if this phone has it. */
    fun backgroundPowerIntent(ctx: Context): Intent? {
        val i = Intent(IQOO_BACKGROUND_POWER).putExtra("packageName", ctx.packageName)
        return if (ctx.packageManager.resolveActivity(i, 0) != null) i else null
    }

    fun appDetails(ctx: Context) = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${ctx.packageName}"))

    fun requiredGranted(ctx: Context) = nearbyGranted(ctx) && notificationsGranted(ctx)

    @SuppressLint("BatteryLife")
    fun rows(ctx: Context, store: SetupStore): List<PermissionRow> = buildList {
        add(PermissionRow(PermissionRow.Id.NEARBY, "Nearby devices", "Find your board and talk to it over Bluetooth.", true,
            nearbyGranted(ctx), runtime = nearbyRuntime()))
        add(PermissionRow(PermissionRow.Id.NOTIFICATIONS, "Notifications", "Shows when screen sharing is on, and lets you resume it if it stops.", true,
            notificationsGranted(ctx), runtime = if (Build.VERSION.SDK_INT >= 33) listOf(Manifest.permission.POST_NOTIFICATIONS) else emptyList(),
            intent = if (Build.VERSION.SDK_INT >= 33) null else Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)))
        add(PermissionRow(PermissionRow.Id.BATTERY, "Battery unrestricted", "Stops Android from pausing screen sharing to save battery.", false,
            batteryUnrestricted(ctx), intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${ctx.packageName}"))))
        backgroundPowerIntent(ctx)?.let {
            add(PermissionRow(PermissionRow.Id.BACKGROUND_POWER, "Background power", "On iQOO and vivo phones, set PhoneBridge to \"Allow background power usage\".", false,
                if (store.backgroundPowerOpened) true else null, intent = it,
                tip = "This opens the list of all apps: find PhoneBridge and choose \"Allow background power usage\". PhoneBridge can't read this setting, so it can't tick it for you."))
        }
        add(PermissionRow(PermissionRow.Id.LAYOUT, "Read the screen layout", "Recommended. Lets the agent read button labels, not just pixels. Read-only: it never taps.", false,
            layoutEnabled(ctx), intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS),
            tip = "If PhoneBridge is greyed out there: open App info → ⋮ → Allow restricted settings, then try again."))
    }
}
