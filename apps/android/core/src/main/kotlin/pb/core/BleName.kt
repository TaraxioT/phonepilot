package pb.core

/**
 * The Keyboard's Bluetooth name (contracts/src/device.ts BLE_NAME_FW … isClickerBleName; same cases in BleNameTest).
 * From fw 0.3.7 it is `Phonepilot Keyboard XXXX-<M>` (XXXX = the last four hex digits of its address, M = the mode
 * letter); the advertisement has room for only the shortened `Phonepilot`, so a phone that has not connected yet sees no
 * id. Before: `Tappet Keyboard XXXX-<M>` (0.3.6, advertised as `Tappet Keyboard`), `Clicker-XXXX-<M>` (0.3.0–0.3.5)
 * and `PhoneBridge-XXXX-<M>` (older). Keyboards on old firmware stay in use, so everything that recognises a Keyboard
 * by name accepts every generation.
 */
object BleName {
    const val FW = "0.3.7"
    /** The only firmware with the `Tappet Keyboard` name (contracts TAPPET_NAME_FW). */
    const val TAPPET_FW = "0.3.6"
    const val PREFIX = "Phonepilot Keyboard"
    /** The shortened names a Keyboard advertises without its id, newest first (contracts BLE_ADV_NAMES). */
    val ADV_NAMES = listOf("Phonepilot", "Tappet Keyboard")
    /** Every prefix a Keyboard's Bluetooth name has had, newest first. */
    val PREFIXES = listOf("Phonepilot Keyboard", "Tappet Keyboard", "Clicker", "PhoneBridge")
    private val NAME = Regex("^(?:Phonepilot Keyboard|Tappet Keyboard|Clicker|PhoneBridge)[ _-]([0-9A-Fa-f]{4})(?:-[A-Za-z])?$")

    /**
     * "Phonepilot Keyboard F429-A", "Tappet Keyboard F429-A", "Clicker-F429-T", "PhoneBridge-F429" → "F429" (upper
     * case); null otherwise, also for the shortened "Phonepilot" and "Tappet Keyboard".
     */
    fun clickerIdFromName(name: String?): String? = name?.let { NAME.matchEntire(it.trim()) }?.groupValues?.get(1)?.uppercase()

    /** True when [name] is a Keyboard's Bluetooth name of any generation, full or shortened. */
    fun isClickerBleName(name: String?): Boolean {
        val n = name?.trim() ?: ""
        return n in ADV_NAMES || clickerIdFromName(n) != null
    }
}
