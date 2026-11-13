package pb.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import pb.app.RigState
import pb.app.board.LinkState
import pb.app.setup.Permissions
import pb.app.setup.SetupController
import pb.core.setup.ServerState
import pb.core.setup.Step
import pb.core.setup.WifiList
import pb.core.setup.WifiState

/** D5: everything at a glance, each line with a one-tap fix. No task box: tasks are given on the website. */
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
    LaunchedEffect(board) { c.ensureLink() }
    // Ask the server now and every 30 s while this screen is open (cheap GET, rotates nothing).
    LaunchedEffect(c.pairing()?.origin) { while (true) { c.checkServer(); kotlinx.coroutines.delay(30_000) } }
    val missing = remember(tick) { Permissions.rows(ctx, c.store).filter { it.granted == false } }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).statusBarsPadding().navigationBarsPadding().padding(horizontal = 20.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)) {
        BrandHeader(trailing = { IconButton(onClick = { c.openSettings() }) { Icon(Icons.Filled.Settings, "Settings") } })

        val allGood = facts.boardBonded && facts.wifiConnected && facts.cloudOnline && facts.sharing && missing.none { it.required }
        SectionCard {
            StatusLine(if (allGood) Health.OK else Health.WARN, if (allGood) "Ready for tasks" else "Needs attention",
                if (allGood) "Give your phone tasks on the website." else "Fix the items marked below.")
        }

        SectionCard {
            val name = c.store.boardName
            // Board
            when {
                name == null || !facts.boardBonded -> StatusLine(Health.WARN, "Board", if (name == null) "No board set up" else "$name isn't paired with this phone") {
                    FilledTonalButton(onClick = { c.openWizardAt(Step.FIND_BOARD) }) { Text("Set up") }
                }
                link == LinkState.READY -> StatusLine(Health.OK, "Board", "$name · firmware ${status?.fw ?: "?"} · ${status?.mode ?: ""}".trimEnd(' ', '·'))
                link == LinkState.CONNECTING -> StatusLine(Health.WORKING, "Board", "Connecting to $name…")
                else -> StatusLine(Health.ERROR, "Board", linkError ?: "$name isn't in Bluetooth range") {
                    FilledTonalButton(onClick = { c.retryLink() }) { Text("Retry") }
                }
            }
            Divider()
            // Wi-Fi
            val s = status
            when {
                s == null -> StatusLine(Health.NEUTRAL, "Wi-Fi", "Shown once the board is connected")
                s.wifi == WifiState.CONNECTED -> StatusLine(Health.OK, "Wi-Fi", listOfNotNull(s.ssid, s.rssi?.let { "signal ${WifiList.bars(it)}/4" }).joinToString(" · ")) {
                    TextButton(onClick = { c.openSingle(Step.WIFI) }) { Text("Change") }
                }
                s.wifi == WifiState.CONNECTING -> StatusLine(Health.WORKING, "Wi-Fi", "Joining ${s.ssid ?: "network"}…")
                else -> StatusLine(Health.ERROR, "Wi-Fi", if (s.wifi == WifiState.FAILED) WifiList.explain(s.err) else "Not set up") {
                    FilledTonalButton(onClick = { c.openSingle(Step.WIFI) }) { Text("Fix") }
                }
            }
            Divider()
            // Server: what GET /app/status says (works before the board is set up)
            val sv = server
            val serverHost = c.pairing()?.origin?.removePrefix("https://")?.removePrefix("http://")
            when {
                serverHost == null -> StatusLine(Health.ERROR, "Server", "Not connected to a server") {
                    FilledTonalButton(onClick = { c.openSingle(Step.SERVER) }) { Text("Connect") }
                }
                sv == null -> StatusLine(Health.WORKING, "Server", serverHost)
                sv.ok -> StatusLine(Health.OK, "Server", "$serverHost\n${sv.text}") { TextButton(onClick = { c.checkServer() }) { Text("Check") } }
                else -> StatusLine(Health.ERROR, "Server", "$serverHost\n${sv.text}") { TextButton(onClick = { c.checkServer() }) { Text("Retry") } }
            }
            Divider()
            // Cloud
            when {
                s == null -> StatusLine(Health.NEUTRAL, "Cloud", "Shown once the board is connected")
                facts.cloudOnline -> StatusLine(Health.OK, "Cloud", "Board online at ${c.website().removePrefix("https://")}")
                s.server == ServerState.CONNECTING -> StatusLine(Health.WORKING, "Cloud", "Board is connecting…")
                else -> StatusLine(Health.ERROR, "Cloud", when (s.server) {
                    ServerState.AUTH_FAILED -> "The server rejected the board's key"
                    ServerState.UNREACHABLE -> "Board can't reach the server: ${WifiList.explain(s.err)}"
                    else -> "Board isn't connected to the server"
                }) { FilledTonalButton(onClick = { c.openSingle(Step.CLOUD) }) { Text("Fix") } }
            }
            Divider()
            // Screen sharing
            if (rig.capturing) StatusLine(Health.OK, "Screen sharing", "On · ${rig.hub.name.lowercase()}" + if (rig.frames > 0) " · ${rig.frames} frames sent" else "") {
                TextButton(onClick = { host.stopSharing() }) { Text("Stop") }
            } else StatusLine(Health.ERROR, "Screen sharing", "Off. Tasks can't see the screen.") {
                FilledTonalButton(onClick = { host.startSharing() }) { Text("Start") }
            }
            Divider()
            // Permissions
            if (missing.isEmpty()) StatusLine(Health.OK, "Permissions", "All allowed")
            else StatusLine(if (missing.any { it.required }) Health.ERROR else Health.WARN, "Permissions", missing.joinToString { it.title }) {
                FilledTonalButton(onClick = { c.openSingle(Step.PERMISSIONS) }) { Text("Review") }
            }
        }

        val url = c.website()
        SectionCard {
            Column(Modifier.padding(16.dp)) {
                Text("Give your phone tasks at", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(url.removePrefix("https://"), style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary)
                Row(Modifier.padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    FilledTonalButton(onClick = { host.openUrl(url) }) { Text("Open website") }
                    OutlinedButton(onClick = { host.shareUrl(url) }) { Text("Share link") }
                }
            }
        }
        ErrorText(msg)
    }
}

@Composable
private fun Divider() = HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant, modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp))
