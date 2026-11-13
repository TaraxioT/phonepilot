package pb.app.setup

import android.content.Context

/** Wizard progress and the chosen board. Plain prefs: nothing secret lives here. */
class SetupStore(context: Context) {
    private val p = context.getSharedPreferences("setup", Context.MODE_PRIVATE)

    var welcomeSeen by flag("welcome_seen")
    var permissionsReviewed by flag("permissions_reviewed")
    var testTapPassed by flag("test_tap_passed")
    var setupComplete by flag("setup_complete")
    var backgroundPowerOpened by flag("bg_power_opened")
    /** Debug builds only: use the simulated board and server. */
    var simulate by flag("simulate")

    var boardAddress: String?
        get() = p.getString("board_address", null)
        set(v) = p.edit().putString("board_address", v).apply()
    var boardName: String?
        get() = p.getString("board_name", null)
        set(v) = p.edit().putString("board_name", v).apply()

    private fun flag(key: String) = object : kotlin.properties.ReadWriteProperty<Any?, Boolean> {
        override fun getValue(thisRef: Any?, property: kotlin.reflect.KProperty<*>) = p.getBoolean(key, false)
        override fun setValue(thisRef: Any?, property: kotlin.reflect.KProperty<*>, value: Boolean) = p.edit().putBoolean(key, value).apply()
    }
}
