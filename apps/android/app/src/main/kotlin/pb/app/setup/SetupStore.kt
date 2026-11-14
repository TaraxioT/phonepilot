package pb.app.setup

import android.content.Context

/** Setup progress on this phone. Plain prefs: nothing secret lives here. */
class SetupStore(context: Context) {
    private val p = context.getSharedPreferences("setup", Context.MODE_PRIVATE)

    /** The one-press permission chain ran to the end once (same key as before, so setups resume). */
    var permissionsAsked by flag("permissions_reviewed")
    var backgroundPowerOpened by flag("bg_power_opened")
    /** Linked, screen and permissions all done once: launches open on Home from then on. */
    var phoneSetupDone by flag("phone_setup_done")
    /** The phone was removed on the computer: the link screen says so until a new code is scanned. */
    var removed by flag("removed")

    private fun flag(key: String) = object : kotlin.properties.ReadWriteProperty<Any?, Boolean> {
        override fun getValue(thisRef: Any?, property: kotlin.reflect.KProperty<*>) = p.getBoolean(key, false)
        override fun setValue(thisRef: Any?, property: kotlin.reflect.KProperty<*>, value: Boolean) = p.edit().putBoolean(key, value).apply()
    }
}
