package pb.core.setup

/**
 * The home screen's Clicker card (design/system.md "Home", item 2), from GET /app/status. One state, one line, at most
 * one action. The phone that holds the Clicker is decided on the server; this only reads it.
 */
sealed interface ClickerCard {
    /** Nothing loaded yet. */
    data object Loading : ClickerCard
    /** "No Clicker" → Attach Clicker. */
    data object None : ClickerCard
    /** Attached from the computer; the Bluetooth part is still to do here → Finish. */
    data class Finish(val name: String) : ClickerCard
    /** Serving another phone → Use it here. [update] = "Update the Clicker to 0.3.0 …" when old firmware can't switch. */
    data class Elsewhere(val name: String, val phoneName: String, val update: String?) : ClickerCard
    /** Attached and connected: nothing to do. */
    data class Connected(val name: String) : ClickerCard
    /** Attached, but the Clicker isn't online. */
    data class Offline(val name: String) : ClickerCard
    /** Attached and online, but not connected to this phone over Bluetooth → Reconnect. */
    data class NotConnected(val name: String) : ClickerCard

    companion object {
        const val PLATFORM = "android"

        fun of(r: RigStatus?, platform: String = PLATFORM): ClickerCard {
            if (r == null) return Loading
            if (r.phoneOnly) return None
            val name = r.clicker?.name?.takeIf { it.isNotBlank() } ?: "Phonepilot Keyboard"
            val me = me(r)
            if (me?.attach == "pending") return Finish(name)
            val active = r.phones?.firstOrNull { it.active }
            if (me != null && active != null && active.id != me.id) {
                return Elsewhere(name, phoneName(active), updateNote(r, platform))
            }
            if (connectedHere(r, platform)) return Connected(name)
            if (!r.bridge.online) return Offline(name)
            return NotConnected(name)
        }

        /** This phone's own entry; `phone` in RigStatus is the active phone, which may be another one. */
        fun me(r: RigStatus): RigStatus.RigPhone? = r.you?.let { you -> r.phones?.firstOrNull { it.id == you } }

        /**
         * The Clicker is connected to this phone: the hub says so (clickerConnected), or, from a hub that doesn't,
         * this phone is active and the Clicker is online, connected over Bluetooth, in this phone's mode.
         */
        fun connectedHere(r: RigStatus, platform: String = PLATFORM): Boolean {
            if (r.phoneOnly) return false
            val me = me(r)
            me?.clickerConnected?.let { return it }
            val activeIsMe = me?.active ?: true
            return activeIsMe && r.bridge.online && r.bridge.bleConnected && r.bridge.mode == modeFor(platform)
        }

        /** The Clicker's mode for a phone kind (contracts MODE_FOR_PLATFORM). */
        fun modeFor(platform: String): String = if (platform == "ios") "abs_mouse" else "touch"

        fun phoneName(p: RigStatus.RigPhone): String =
            p.name.ifBlank { if (p.platform == "ios") "the iPhone" else "another phone" }

        /**
         * "Update the Clicker to 0.3.0 …", only where it matters: the Clicker runs older firmware and another phone of
         * the same kind is attached to it, so Use it here between the two needs the update.
         */
        fun updateNote(r: RigStatus, platform: String = PLATFORM): String? {
            val clicker = r.clicker ?: return null
            if (clicker.features.selectPhone || Firmware.hasClickerFeatures(clicker.fw ?: r.bridge.fw)) return null
            val you = r.you ?: return null
            val sameKind = r.phones.orEmpty().any { it.id != you && (it.platform ?: PLATFORM) == platform }
            if (!sameKind) return null
            val kind = if (platform == "ios") "two iPhones" else "two Android phones"
            return "Update the Phonepilot Keyboard to ${SetupContract.CLICKER_FEATURES_FW} to switch between $kind"
        }

        /** Words for a refused Use it here, by ApiError code (the server's own detail wins when it has one). */
        fun explainUseError(code: String, detail: String?): String = when (code) {
            "busy" -> StepWords.BUSY
            "needs_clicker" -> detail ?: "Attach a Phonepilot Keyboard so the AI can work on this phone."
            else -> detail ?: "The Phonepilot Keyboard couldn't switch to this phone. Try again."
        }
    }
}
