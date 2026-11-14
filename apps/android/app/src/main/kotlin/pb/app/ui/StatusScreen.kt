package pb.app.ui

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.delay
import pb.app.RigState
import pb.app.board.LinkState
import pb.app.setup.Permissions
import pb.app.setup.SetupController
import pb.core.setup.BoardHolder
import pb.core.setup.ServerState
import pb.core.setup.Step
import pb.core.setup.WifiList
import pb.core.setup.WifiState

/** Everything at a glance, one lamp per live thing, each with a one-tap fix. No task box: tasks are given on the website. */
@Composable
fun StatusScreen(c: SetupController, host: Host) {
    val ctx = LocalContext.current
    val facts by c.facts.collectAsState()
    val tick by c.ticks.collectAsState()
    val board by c.board.collectAsState()
    val link by board.link.collectAsState()
    val status by board.status.collectAsState()
    val linkError by board.error.collectAsState()
    val rig by RigState.flow.collectAsState()
    val msg by c.message.collectAsState()
    val server by c.server.collectAsState()
    val rigStatus by c.rig.collectAsState()
    val use by c.use.collectAsState()
    val other = rigStatus?.let(BoardHolder::of) as? BoardHolder.Other
    var confirmUse by remember { mutableStateOf(false) }
    LaunchedEffect(board) { c.ensureLink() }
    // Ask the server now and every 30 s while this screen is open (cheap GET, rotates nothing).
    LaunchedEffect(c.pairing()?.origin) { while (true) { c.checkServer(); delay(30_000) } }
    val missing = remember(tick) { Permissions.rows(ctx, c.store).filter { it.granted == false } }

    Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().verticalScroll(rememberScrollState())
        .padding(horizontal = Board.Space.s16, vertical = Board.Space.s16), verticalArrangement = Arrangement.spacedBy(Board.Space.s16)) {
        BrandHeader(trailing = { IconButton(onClick = { c.openSettings() }) { Icon(Icons.Filled.Settings, "Settings", tint = Ink.fg) } })

        val screenOk = facts.sharing || facts.a11yScreenshots
        val allGood = facts.boardBonded && !facts.boardElsewhere && facts.wifiConnected && facts.cloudOnline && screenOk && missing.none { it.required }
        // The headline sits on the board itself: one big pad and a display-face verdict.
        // Another phone holding the shared board isn't a fault: it's a choice, shown as such.
        val away = other != null && !use.running
        Row(verticalAlignment = Alignment.CenterVertically) {
            Pad(when { allGood -> LampState.OK; use.running -> LampState.WORKING; away -> LampState.OFF; else -> LampState.DANGER }, size = 36.dp)
            Spacer(Modifier.width(Board.Space.s16))
            Column {
                Heading(when { allGood -> "Ready for tasks"; use.running -> "Switching…"; away -> "Board on ${other!!.name}"; else -> "Needs attention" },
                    style = BoardType.display.copy(fontSize = 26.sp, lineHeight = 30.sp))
                Text(when {
                    allGood -> "Give it tasks on the website."
                    use.running -> "The board is restarting as a touch screen for this phone."
                    away -> "Tasks run on ${other!!.name}. Use it here to switch."
                    else -> "Fix the rows marked below."
                }, style = BoardType.body, color = Ink.fg2)
            }
        }

        Card(legend = "Rig", padded = false) {
            val name = c.store.boardName
            // Board
            when {
                use.running -> StatusRow(LampState.WORKING, "Board", "Switching…")
                other != null -> StatusRow(if (use.error != null) LampState.DANGER else LampState.OFF, "Board",
                    "On ${other.name}" + (use.error?.let { "\n$it" } ?: "")) {
                    SecondaryButton("Use it here", compact = true, onClick = { confirmUse = true })
                }
                name == null || !facts.boardBonded -> StatusRow(LampState.DANGER, "Board", if (name == null) "No board set up" else "$name isn't paired with this phone") {
                    SecondaryButton("Set up", compact = true, onClick = { c.runSetupAgain() })
                }
                link == LinkState.READY -> StatusRow(LampState.OK, "Board", "$name · firmware ${status?.fw ?: "?"} · ${status?.mode ?: ""}".trimEnd(' ', '·'))
                link == LinkState.CONNECTING -> StatusRow(LampState.WORKING, "Board", "Connecting to $name…")
                else -> StatusRow(LampState.DANGER, "Board", linkError ?: "$name isn't in Bluetooth range") {
                    SecondaryButton("Retry", compact = true, onClick = { c.retryLink() })
                }
            }
            Div()
            // Wi-Fi
            val s = status
            when {
                s == null -> StatusRow(LampState.OFF, "Wi-Fi", "Shown once the board is connected")
                s.wifi == WifiState.CONNECTED -> StatusRow(LampState.OK, "Wi-Fi", listOfNotNull(s.ssid, s.rssi?.let { "signal ${WifiList.bars(it)}/4" }).joinToString(" · ")) {
                    SecondaryButton("Change", compact = true, onClick = { c.openSingle(Step.WIFI) })
                }
                s.wifi == WifiState.CONNECTING -> StatusRow(LampState.WORKING, "Wi-Fi", "Joining ${s.ssid ?: "network"}…")
                else -> StatusRow(LampState.DANGER, "Wi-Fi", if (s.wifi == WifiState.FAILED) WifiList.explain(s.err) else "Not set up") {
                    SecondaryButton("Fix", compact = true, onClick = { c.openSingle(Step.WIFI) })
                }
            }
            Div()
            // Server: what GET /app/status says (works before the board is set up)
            val sv = server
            val serverHost = c.pairing()?.origin?.removePrefix("https://")?.removePrefix("http://")
            when {
                serverHost == null -> StatusRow(LampState.DANGER, "Server", "Not connected to a server") {
                    SecondaryButton("Connect", compact = true, onClick = { c.openSingle(Step.SERVER) })
                }
                sv == null -> StatusRow(LampState.WORKING, "Server", serverHost)
                sv.ok -> StatusRow(LampState.OK, "Server", "$serverHost\n${sv.text}")
                else -> StatusRow(LampState.DANGER, "Server", "$serverHost\n${sv.text}") { SecondaryButton("Retry", compact = true, onClick = { c.checkServer() }) }
            }
            Div()
            // Cloud
            when {
                s == null -> StatusRow(LampState.OFF, "Cloud", "Shown once the board is connected")
                facts.cloudOnline -> StatusRow(LampState.OK, "Cloud", "Board online")
                s.server == ServerState.CONNECTING -> StatusRow(LampState.WORKING, "Cloud", "Board is connecting…")
                else -> StatusRow(LampState.DANGER, "Cloud", when (s.server) {
                    ServerState.AUTH_FAILED -> "The server rejected the board's key"
                    ServerState.UNREACHABLE -> "Board can't reach the server: ${WifiList.explain(s.err)}"
                    else -> "Board isn't connected to the server"
                }) { SecondaryButton("Fix", compact = true, onClick = { c.openSingle(Step.CLOUD) }) }
            }
            Div()
            // Screenshots: from the accessibility service on Android 11+, else screen sharing.
            val sent = if (rig.frames > 0) " · ${rig.frames} frames sent" else ""
            if (facts.a11yScreenshots) StatusRow(if (rig.hub == RigState.Hub.CONNECTED) LampState.OK else LampState.WORKING,
                "Screenshots · via accessibility", rig.hub.name.lowercase() + sent)
            else if (rig.capturing) StatusRow(LampState.OK, "Screen sharing", "On · ${rig.hub.name.lowercase()}$sent") {
                SecondaryButton("Stop", compact = true, onClick = { host.stopSharing() })
            } else StatusRow(LampState.DANGER, "Screen sharing", "Off. Tasks can't see the screen.") {
                SecondaryButton("Start", compact = true, onClick = { host.startSharing() })
            }
            Div()
            // Permissions
            if (missing.isEmpty()) StatusRow(LampState.OK, "Permissions", "All allowed")
            else StatusRow(if (missing.any { it.required }) LampState.DANGER else LampState.OFF, "Permissions", missing.joinToString { it.title }) {
                SecondaryButton("Review", compact = true, onClick = { c.openSingle(Step.PERMISSIONS) })
            }
        }

        val url = c.website()
        Card(legend = "Give it tasks at") {
            Text(url.removePrefix("https://"), style = BoardType.mono.copy(fontSize = 14.sp, lineHeight = 20.sp), color = Ink.fg)
            VSpace(Board.Space.s16)
            PrimaryButton("Open website", onClick = { host.openUrl(url) })
            VSpace(Board.Space.s8)
            SecondaryButton("Share link", onClick = { host.shareUrl(url) })
        }
        ErrorText(msg)
    }
    if (confirmUse) UseBoardDialog(other?.name ?: "The other phone", onDismiss = { confirmUse = false }) { confirmUse = false; c.useBoardHere() }
}

@Composable
private fun Div() = LineDivider(Modifier.padding(horizontal = Board.Space.s16))

/** Confirms taking the shared board from [otherName] (it stops working there). */
@Composable
fun UseBoardDialog(otherName: String, onDismiss: () -> Unit, onOk: () -> Unit) =
    AlertDialog(onDismissRequest = onDismiss, containerColor = Board.silk, titleContentColor = Board.ink, textContentColor = Board.ink2,
        shape = Board.shape, tonalElevation = 0.dp,
        modifier = Modifier.border(Board.border, Board.ink, Board.shape),
        title = { Text("USE THE BOARD HERE?", style = BoardType.title) },
        text = { Text("The board restarts as a touch screen for this phone. $otherName loses it until you switch back.", style = BoardType.body) },
        confirmButton = { WithInks(OnSilk) { DangerButton("Use it here", onClick = onOk, compact = true) } },
        dismissButton = { WithInks(OnSilk) { SecondaryButton("Cancel", onClick = onDismiss, compact = true) } })
