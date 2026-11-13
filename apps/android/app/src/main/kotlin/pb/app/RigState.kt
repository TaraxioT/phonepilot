package pb.app

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/** Process-wide status for the UI. Written by CaptureService, TreeService and HubClient. */
object RigState {
    enum class Hub { OFF, CONNECTING, CONNECTED, UNAUTHORIZED }

    data class Snapshot(
        /** The phone service runs: the socket to the rig is up or reconnecting. */
        val online: Boolean = false,
        /** Screen sharing (MediaProjection) runs. */
        val capturing: Boolean = false,
        /** The accessibility service is connected (on Android 11+ it also takes the screenshots). */
        val a11y: Boolean = false,
        /** The last frame's source and capture time. */
        val lastSource: pb.core.FrameSource? = null,
        val lastCaptureMs: Long? = null,
        val hub: Hub = Hub.OFF,
        val lastError: String? = null,
        val frames: Int = 0,
        val lastFrameMs: Long? = null,
    )

    private val state = MutableStateFlow(Snapshot())
    val flow: StateFlow<Snapshot> = state.asStateFlow()

    fun update(f: (Snapshot) -> Snapshot) = state.update(f)
}
