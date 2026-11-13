package pb.app.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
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
import pb.app.BuildConfig
import pb.app.setup.SetupController
import pb.core.setup.Step

@Composable
fun SettingsScreen(c: SetupController, host: Host) {
    var confirm by remember { mutableStateOf<Confirm?>(null) }
    val msg by c.message.collectAsState()
    val pairing = c.pairing()
    Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().verticalScroll(rememberScrollState())
        .padding(horizontal = Console.Space.s16, vertical = Console.Space.s8), verticalArrangement = Arrangement.spacedBy(Console.Space.s16)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = { c.back() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back", tint = Console.ink) }
            Text("Settings", style = ConsoleType.title, color = Console.ink)
        }
        Card(legend = "Setup", padded = false) {
            Item("Change Wi-Fi network", "Move the board to another network") { c.openSingle(Step.WIFI) }
            Div()
            Item("Permissions", "Review what PhoneBridge is allowed to do") { c.openSingle(Step.PERMISSIONS) }
            Div()
            Item("Run setup again", "The checklist again; rows that are still done tick at once") { c.runSetupAgain() }
        }
        Card(legend = "Board", padded = false) {
            Item("Board", c.store.boardName ?: "None", mono = true)
            Div()
            Item("Forget the board", "Erases the board's Wi-Fi and server settings and unpairs it", danger = true) { confirm = Confirm.BOARD }
        }
        Card(legend = "Server", padded = false) {
            Item("Server", pairing?.let { "${it.origin}\nrig ${it.rigId}" } ?: "Not connected", mono = pairing != null)
            Div()
            Item("Scan a new pairing code", "Connect this phone to a different rig") { host.scanQr() }
            if (pairing != null) { Div(); Item("Disconnect from server", "Stops screen sharing and forgets the rig", danger = true) { confirm = Confirm.SERVER } }
        }
        if (BuildConfig.DEBUG) Card { SimulateSwitch(c) }
        Legend("PhoneBridge ${BuildConfig.VERSION_NAME}", modifier = Modifier.padding(horizontal = Console.Space.s8))
        ErrorText(msg)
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
private fun Item(title: String, detail: String, danger: Boolean = false, mono: Boolean = false, onClick: (() -> Unit)? = null) {
    Column(Modifier.fillMaxWidth().heightIn(min = Console.touchTarget).then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
        .padding(horizontal = Console.Space.s16, vertical = Console.Space.s12)) {
        Text(title, style = ConsoleType.bodyStrong, color = if (danger) Console.danger else Console.ink)
        Text(detail, style = if (mono) ConsoleType.mono else ConsoleType.small, color = Console.ink2)
    }
}

@Composable
private fun Div() = LineDivider(Modifier.padding(horizontal = Console.Space.s16))

@Composable
private fun ConfirmDialog(title: String, text: String, ok: String, onDismiss: () -> Unit, onOk: () -> Unit) =
    AlertDialog(onDismissRequest = onDismiss, containerColor = Console.surface, titleContentColor = Console.ink, textContentColor = Console.ink2,
        shape = Console.shapeLg,
        title = { Text(title, style = ConsoleType.title) }, text = { Text(text, style = ConsoleType.body) },
        confirmButton = { TextButton(onClick = onOk) { Text(ok, style = ConsoleType.bodyStrong, color = Console.danger) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel", style = ConsoleType.bodyStrong, color = Console.ink) } })
