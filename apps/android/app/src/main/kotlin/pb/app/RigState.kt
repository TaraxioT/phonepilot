package pb.app

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/** Process-wide status for the UI. Written by CaptureService and HubClient. */
object RigState {
    enum class Hub { OFF, CONNECTING, CONNECTED, UNAUTHORIZED }

    data class Snapshot(
        val capturing: Boolean = false,
        val hub: Hub = Hub.OFF,
        val lastError: String? = null,
        val frames: Int = 0,
        val lastFrameMs: Long? = null,
    )

    private val state = MutableStateFlow(Snapshot())
    val flow: StateFlow<Snapshot> = state.asStateFlow()

    fun update(f: (Snapshot) -> Snapshot) = state.update(f)
}
