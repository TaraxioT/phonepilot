package pb.core

/**
 * The Keyboard's Bluetooth name (contracts/src/device.ts BLE_NAME_FW … isClickerBleName; same cases in BleNameTest).
 * From fw 0.3.6 it is `Tappet Keyboard XXXX-<M>` (XXXX = the last four hex digits of its address, M = the mode letter);
 * the advertisement carries only the shortened `Tappet Keyboard`, so a phone that has not connected yet sees no id.
 * Before: `Clicker-XXXX-<M>` (0.3.0–0.3.5) and `PhoneBridge-XXXX-<M>` (older). Keyboards on old firmware stay in use,
 * so everything that recognises a Keyboard by name accepts all three.
 */
object BleName {
    const val FW = "0.3.6"
    const val PREFIX = "Tappet Keyboard"
    /** Every prefix a Keyboard's Bluetooth name has had, newest first. */
    val PREFIXES = listOf("Tappet Keyboard", "Clicker", "PhoneBridge")
    private val NAME = Regex("^(?:Tappet Keyboard|Clicker|PhoneBridge)[ _-]([0-9A-Fa-f]{4})(?:-[A-Za-z])?$")

    /** "Tappet Keyboard F429-A", "Clicker-F429-T", "PhoneBridge-F429" → "F429" (upper case); null otherwise, also for "Tappet Keyboard". */
    fun clickerIdFromName(name: String?): String? = name?.let { NAME.matchEntire(it.trim()) }?.groupValues?.get(1)?.uppercase()

    /** True when [name] is a Keyboard's Bluetooth name of any generation, full or shortened. */
    fun isClickerBleName(name: String?): Boolean {
        val n = name?.trim() ?: ""
        return n == PREFIX || clickerIdFromName(n) != null
    }
}
