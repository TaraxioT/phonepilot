package pb.core.setup

/**
 * Who holds the one board several phones share (contracts/src/setup.ts APP_ROUTES useBoard). One phone is active and
 * the board runs in its mode: Android touch (`-T` identity), iPhone mouse (`-A`).
 */
sealed interface BoardHolder {
    /** The hub didn't say (no `phones` or `you`): behave as before, as if this phone holds it. */
    data object Unknown : BoardHolder
    data object ThisPhone : BoardHolder
    /** Another phone holds it; [name] is never blank. */
    data class Other(val name: String, val platform: String?) : BoardHolder

    companion object {
        /** The board mode a platform needs (contracts PointerMode). */
        fun modeFor(platform: String): String = if (platform == "ios") "abs_mouse" else "touch"

        fun of(r: RigStatus): BoardHolder {
            val phones = r.phones ?: return Unknown
            val you = r.you ?: return Unknown
            val active = phones.firstOrNull { it.active } ?: return Unknown
            if (active.id == you) return ThisPhone
            return Other(active.name.ifBlank { if (active.platform == "ios") "the iPhone" else "another phone" }, active.platform)
        }

        /**
         * "The board is connected to this phone" (contract): this phone is active, the board is online, its Bluetooth
         * is connected, and it runs in this platform's mode. False whenever the hub can't say who is active.
         */
        fun connectedHere(r: RigStatus, platform: String = "android"): Boolean =
            of(r) == ThisPhone && r.bridge.online && r.bridge.bleConnected && r.bridge.mode == modeFor(platform)

        /** This phone's own entry (online etc.); `phone` in RigStatus is the active phone, which may be another one. */
        fun me(r: RigStatus): RigStatus.RigPhone? = r.you?.let { you -> r.phones?.firstOrNull { it.id == you } }

        /** Words for POST /app/use-board failures, by ApiError code. */
        fun explainUseError(code: String, fallback: String?): String = when (code) {
            "busy" -> "A task is running on the board. Try when it ends."
            else -> fallback ?: "Couldn't switch the board ($code)"
        }
    }
}
