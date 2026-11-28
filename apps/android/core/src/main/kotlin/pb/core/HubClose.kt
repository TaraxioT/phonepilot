package pb.core

/**
 * What the phone socket does when the hub closes it or refuses it (contracts/src/setup.ts HUB_CLOSE, decision D-9).
 * The phone's token identifies the phone, so a move to another hub never needs a new link: reconnect with the same token.
 */
object HubClose {
    const val REPLACED = 4000
    const val TOKEN_ROTATED = 4001
    const val NO_REPLY = 4002
    const val IDLE = 4003
    /** The phone was deleted on the computer: its token is dead. */
    const val REMOVED = 4004
    /** The phone moved to another hub (attached, detached, or its Clicker changed). */
    const val MOVED = 4005

    const val REMOVED_TEXT = "This phone was removed. Scan a new code to link it again."

    enum class Next {
        /** Connect again at once, same token. */
        RECONNECT_NOW,
        /** Connect again after the backoff. */
        BACKOFF,
        /** Stop: the phone is gone from the account. Show [REMOVED_TEXT]. */
        REMOVED,
    }

    fun onClose(code: Int): Next = when (code) {
        REMOVED -> Next.REMOVED
        MOVED, NO_REPLY, IDLE -> Next.RECONNECT_NOW
        else -> Next.BACKOFF
    }

    /**
     * Whether a connection that just ended should show as reconnecting. Not after stop(): the client is finished and its
     * owner already reported the socket off (the close handshake arrives later). Not once the phone was removed.
     */
    fun showsReconnecting(stopped: Boolean, removed: Boolean): Boolean = !stopped && !removed

    /** The upgrade itself failed. 401/403: no phone has this token any more (deleted while the app was closed). */
    fun onRefused(httpStatus: Int?): Next = if (httpStatus == 401 || httpStatus == 403) Next.REMOVED else Next.BACKOFF
}
