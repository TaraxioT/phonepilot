package pb.app.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import pb.app.setup.PhoneController
import pb.core.HubClose
import pb.core.setup.PhoneSetup
import pb.core.setup.SetupStep
import pb.core.setup.StepWords

/** A page's column: safe-drawing insets (edge to edge), gutter 16, at most one readable column wide, scrolling. */
@Composable
fun Page(modifier: Modifier = Modifier, content: @Composable androidx.compose.foundation.layout.ColumnScope.() -> Unit) {
    Box(modifier.windowInsetsPadding(WindowInsets.safeDrawing), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = Neo.columnMax).fillMaxSize().verticalScroll(rememberScrollState())
            .padding(horizontal = Neo.Space.s16, vertical = Neo.Space.s24), verticalArrangement = Arrangement.spacedBy(Neo.Space.s20), content = content)
    }
}

/**
 * Not linked yet (or removed on the computer). One thing to do: scan the code the computer shows under Add phone.
 * The dot breathes blue, the Clicker's "waiting to be attached" light.
 */
@Composable
fun LinkScreen(c: PhoneController, host: Host, modifier: Modifier) {
    val removed by c.removed.collectAsState()
    val colors = Neo.colors
    Page(modifier) {
        Label("PhoneBridge")
        Text("Link this phone", style = NeoType.display, color = colors.ink)
        Muted("On your computer, open esp-auto and choose Add phone. Then scan the code with this phone's camera and tap the link.",
            style = NeoType.body)
        if (removed) Banner(HubClose.REMOVED_TEXT)
        Card {
            Row(verticalAlignment = Alignment.CenterVertically) {
                CodeFrame(Modifier.size(72.dp))
                Spacer(Modifier.width(Neo.Space.s16))
                Column(Modifier.weight(1f)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        StatusDot(DotState.ATTACHING)
                        Spacer(Modifier.width(Neo.Space.s8))
                        Text("Waiting for the code", style = NeoType.heading, color = colors.ink)
                    }
                    Muted("The camera opens PhoneBridge and links it. Nothing else to type.")
                }
            }
        }
        NeoButton("Scan the code", onClick = { host.scanCode() })
        Muted("No camera app handy? Scan the code here instead.", style = NeoType.caption)
    }
}

/** A code's corner brackets, drawn in ink: the thing to point the camera at. */
@Composable
private fun CodeFrame(modifier: Modifier) {
    val ink = Neo.colors.ink
    val dot = Neo.colors.accent
    Canvas(modifier.clearAndSetSemantics { }) {
        val w = size.minDimension
        val s = 3.dp.toPx()
        val l = w * 0.28f
        fun corner(x: Float, y: Float, dx: Float, dy: Float) {
            drawLine(ink, Offset(x, y), Offset(x + dx * l, y), s, StrokeCap.Square)
            drawLine(ink, Offset(x, y), Offset(x, y + dy * l), s, StrokeCap.Square)
        }
        val o = s / 2
        corner(o, o, 1f, 1f); corner(w - o, o, -1f, 1f); corner(o, w - o, 1f, -1f); corner(w - o, w - o, -1f, -1f)
        val cell = w / 9f
        for ((cx, cy) in listOf(2 to 2, 4 to 2, 6 to 3, 3 to 4, 5 to 5, 2 to 6, 6 to 6, 4 to 6)) {
            drawRect(if (cx == 5 && cy == 5) dot else ink, Offset(cx * cell, cy * cell), androidx.compose.ui.geometry.Size(cell, cell))
        }
    }
}

/**
 * The phone's own setup, the first time (Add phone, the Android part): linked → screen → permissions. Each step
 * ticks itself as Android reports it; the computer's Add phone sheet shows the same steps live.
 */
@Composable
fun SetupScreen(c: PhoneController, host: Host, modifier: Modifier) {
    val f by c.facts.collectAsState()
    LaunchedEffect(Unit) { c.loadStatus() }
    val current = PhoneSetup.current(f)
    Page(modifier) {
        Label("Add phone")
        Text("Set up this phone", style = NeoType.display, color = Neo.colors.ink)
        Muted("Two things on this phone. Your computer shows each step as it ticks.", style = NeoType.body)
        StepList(PhoneSetup.steps.map { s -> phoneStepRow(c, host, f, s, current) })
    }
}

/** One row of the phone's own steps, shared by Setup and Home's "This phone" card. */
fun phoneStepRow(c: PhoneController, host: Host, f: PhoneSetup.Facts, s: SetupStep, current: SetupStep?): StepRow {
    val done = PhoneSetup.isDone(s, f)
    val state = when {
        done -> StampState.DONE
        s == SetupStep.PERMISSIONS && f.permissionsRefused && s == current -> StampState.FAILED
        s == current -> StampState.CURRENT
        else -> StampState.PENDING
    }
    val title = when (s) {
        SetupStep.PERMISSIONS -> "Notifications on"
        else -> StepWords.title(s)
    }
    val detail = when {
        s == SetupStep.LINKED && done -> f.phoneName?.let { "Linked as $it" }
        s == SetupStep.SCREEN && !done && s == current -> if (c.needsScreenSharing) "Android asks to share the screen. Choose the entire screen."
            else "Turn on PhoneBridge in the list, then come back. It also takes the screenshots."
        s == SetupStep.PERMISSIONS && state == StampState.FAILED -> "Notifications are off. Turn them on in App info."
        s == SetupStep.PERMISSIONS && !done && s == current -> "Android asks a few questions. Nearby devices lets PhoneBridge find the Clicker."
        else -> null
    }
    val action: (@Composable androidx.compose.foundation.layout.ColumnScope.() -> Unit)? = if (s != current) null else when (s) {
        SetupStep.SCREEN -> { { NeoButton(if (c.needsScreenSharing) "Start screen sharing" else "Let the AI see the screen", onClick = { host.openScreenAccess() }) } }
        SetupStep.PERMISSIONS -> { {
            NeoButton("Allow", onClick = { host.allowPermissions() })
            if (f.permissionsRefused) NeoButton("Open App info", onClick = { host.openAppInfo() }, kind = ButtonKind.SECONDARY, large = true)
        } }
        else -> null
    }
    return StepRow(s.name, title, state, detail, action)
}
