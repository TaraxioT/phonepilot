package pb.app.ui

import android.content.Intent
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow

/** What the UI needs from the Activity (system dialogs and activity results). */
interface Host {
    fun requestPermissions(perms: List<String>)
    fun open(intent: Intent): Boolean
    fun startSharing()
    fun stopSharing()
    fun scanQr()
    fun openUrl(url: String)
    fun shareUrl(url: String)
    fun unpairServer()
    fun realScreenSize(): Pair<Int, Int>
}

/** Every touch-down the Activity sees, with the input device's name, for the "Watch this" step. */
object TouchProbe {
    data class Touch(val rawX: Float, val rawY: Float, val device: String?, val atMs: Long)
    private val flow = MutableSharedFlow<Touch>(extraBufferCapacity = 8)
    val touches = flow.asSharedFlow()
    fun emit(t: Touch) { flow.tryEmit(t) }
}
