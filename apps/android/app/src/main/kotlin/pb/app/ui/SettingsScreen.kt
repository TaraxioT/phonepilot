package pb.app.ui

import androidx.compose.foundation.clickable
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
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import pb.app.BuildConfig
import pb.app.setup.SetupController
import pb.core.setup.Step

@Composable
fun SettingsScreen(c: SetupController, host: Host) {
    var confirm by remember { mutableStateOf<Confirm?>(null) }
    val msg by c.message.collectAsState()
    val pairing = c.pairing()
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).statusBarsPadding().navigationBarsPadding().padding(horizontal = 12.dp, vertical = 4.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = { c.back() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") }
            Text("Settings", style = MaterialTheme.typography.titleLarge)
        }
        Column(Modifier.padding(horizontal = 8.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            SectionCard {
                Item("Change Wi-Fi network", "Move the board to another network") { c.openSingle(Step.WIFI) }
                Div()
                Item("Permissions", "Review what PhoneBridge is allowed to do") { c.openSingle(Step.PERMISSIONS) }
                Div()
                Item("Run setup again", "Walk through every step; finished steps are skipped") { c.runSetupAgain() }
            }
            SectionCard {
                Item("Board", c.store.boardName ?: "None") {}
                Div()
                Item("Forget the board", "Erases the board's Wi-Fi and server settings and unpairs it", danger = true) { confirm = Confirm.BOARD }
            }
            SectionCard {
                Item("Server", pairing?.let { "${it.origin}\nRig ${it.rigId}" } ?: "Not connected") {}
                Div()
                Item("Scan a new pairing code", "Connect this phone to a different rig") { host.scanQr() }
                if (pairing != null) { Div(); Item("Disconnect from server", "Stops screen sharing and forgets the rig", danger = true) { confirm = Confirm.SERVER } }
            }
            if (BuildConfig.DEBUG) SectionCard { Column(Modifier.padding(16.dp)) { SimulateSwitch(c) } }
            Text("PhoneBridge ${BuildConfig.VERSION_NAME}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 8.dp))
            ErrorText(msg)
        }
    }
    when (confirm) {
        Confirm.BOARD -> ConfirmDialog("Forget the board?", "The board loses its Wi-Fi and server settings, and this phone unpairs from it. You can set it up again later.",
            "Forget", onDismiss = { confirm = null }) { confirm = null; c.forgetBoard() }
        Confirm.SERVER -> ConfirmDialog("Disconnect from the server?", "Screen sharing stops and this phone forgets the rig. Scan a pairing code to connect again.",
            "Disconnect", onDismiss = { confirm = null }) { confirm = null; host.unpairServer() }
        null -> Unit
    }
}

private enum class Confirm { BOARD, SERVER }

@Composable
private fun Item(title: String, detail: String, danger: Boolean = false, onClick: () -> Unit) {
    Column(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 14.dp)) {
        Text(title, style = MaterialTheme.typography.titleMedium, color = if (danger) MaterialTheme.colorScheme.error else Color.Unspecified)
        Text(detail, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun Div() = HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant, modifier = Modifier.padding(horizontal = 16.dp))

@Composable
private fun ConfirmDialog(title: String, text: String, ok: String, onDismiss: () -> Unit, onOk: () -> Unit) =
    AlertDialog(onDismissRequest = onDismiss, title = { Text(title) }, text = { Text(text) },
        confirmButton = { Button(onClick = onOk) { Text(ok) } }, dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } })
