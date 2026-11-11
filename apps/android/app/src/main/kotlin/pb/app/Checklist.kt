package pb.app

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings

/** Phone-side setup the rig needs. Each item is checked live where Android lets us; the rest are manual. */
object Checklist {
    enum class State { OK, MISSING, UNKNOWN }

    data class Item(val title: String, val detail: String, val state: State, val action: Intent?)

    fun items(ctx: Context): List<Item> = listOf(
        Item("Paired with a rig", ctx.app.pairing.load()?.let { "${it.origin} · ${it.rigId}" } ?: "Scan the rig's QR code",
            if (ctx.app.pairing.load() != null) State.OK else State.MISSING, null),
        bluetooth(ctx),
        Item("Notifications allowed", "Shows the screen-sharing notification",
            if (Build.VERSION.SDK_INT < 33 || ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) State.OK else State.MISSING,
            appDetails(ctx)),
        Item("Battery: no restrictions", "Stops Android from pausing screen sharing in the background",
            if (ctx.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(ctx.packageName)) State.OK else State.MISSING,
            @SuppressLint("BatteryLife") Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${ctx.packageName}"))),
        Item("OriginOS: Autostart on", "Settings → Apps → Autostart → PhoneBridge",
            State.UNKNOWN, vendor(ctx, "com.android.settings", "com.vivo.overseas.settings.OverseasSettings\$SelfStartListActivity")),
        Item("OriginOS: high background power use allowed", "Battery → Background power consumption management → PhoneBridge",
            State.UNKNOWN, vendor(ctx, "com.iqoo.powersaving", "com.iqoo.powersaving.BackgroundHighUsageActivity")),
        Item("OriginOS: locked in Recents", "Open Recents and lock the PhoneBridge card (pull it down / lock icon)", State.UNKNOWN, null),
        Item("Accessibility service (optional)", "Adds the on-screen element tree to frames",
            if (isAccessibilityEnabled(ctx)) State.OK else State.MISSING, Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)),
    )

    private fun bluetooth(ctx: Context): Item {
        val title = "Bluetooth paired to PhoneBridge-…-T"
        val action = Intent(Settings.ACTION_BLUETOOTH_SETTINGS)
        if (Build.VERSION.SDK_INT >= 31 && ctx.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
            return Item(title, "Allow Nearby devices to check, or pair in Bluetooth settings", State.UNKNOWN, action)
        }
        @SuppressLint("MissingPermission")
        val names = runCatching {
            ctx.getSystemService(BluetoothManager::class.java)?.adapter?.bondedDevices?.mapNotNull { it.name }.orEmpty()
        }.getOrDefault(emptyList())
        val bridge = names.firstOrNull { it.startsWith("PhoneBridge-") }
        return when {
            bridge == null -> Item(title, "Pair the bridge in Bluetooth settings", State.MISSING, action)
            !bridge.endsWith("-T") -> Item(title, "$bridge is not in touch mode (expected …-T)", State.MISSING, action)
            else -> Item(title, bridge, State.OK, action)
        }
    }

    fun isAccessibilityEnabled(ctx: Context): Boolean {
        val enabled = Settings.Secure.getString(ctx.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: return false
        val me = ComponentName(ctx, "pb.app.TreeService")
        return enabled.split(':').any { ComponentName.unflattenFromString(it) == me }
    }

    /** A vendor settings screen if this phone has it and lets us open it, else the app's details page. */
    private fun vendor(ctx: Context, pkg: String, cls: String): Intent {
        val i = Intent().setClassName(pkg, cls)
        val info = runCatching { ctx.packageManager.resolveActivity(i, 0)?.activityInfo }.getOrNull()
        return if (info != null && info.exported) i else appDetails(ctx)
    }

    private fun appDetails(ctx: Context) =
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${ctx.packageName}"))
}
