package pb.app.ui

import android.bluetooth.BluetoothAdapter
import android.content.Intent
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.layout.imePadding
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionOnScreen
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import pb.app.BuildConfig
import pb.app.board.LinkState
import pb.app.setup.CloudProgress
import pb.app.setup.PermissionRow
import pb.app.setup.Permissions
import pb.app.setup.SetupController
import pb.core.setup.Step
import pb.core.setup.TapCheck
import pb.core.setup.WifiList
import pb.core.setup.WifiNetwork
import pb.core.setup.WifiState
import pb.core.setup.Wizard

/** One wizard step, either inside the wizard or opened on its own from the status screen (`single`). */
@Composable
fun StepPage(c: SetupController, host: Host, step: Step, single: Boolean) {
    when (step) {
        Step.WELCOME -> Welcome(c, single)
        Step.SERVER -> Server(c, host, single)
        Step.PERMISSIONS -> PermissionsStep(c, host, single)
        Step.FIND_BOARD -> FindBoard(c, host, single)
        Step.PAIR -> Pair(c, single)
        Step.WIFI -> WifiStep(c, single)
        Step.CLOUD -> Cloud(c, single)
        Step.SHARING -> Sharing(c, host, single)
        Step.TEST_TAP -> TestTap(c, host, single)
        Step.READY -> Ready(c, host)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun StepLayout(
    c: SetupController, step: Step, single: Boolean, title: String?, subtitle: String?,
    bottom: @Composable ColumnScope.() -> Unit, body: @Composable ColumnScope.() -> Unit,
) {
    val msg by c.message.collectAsState()
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 8.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically) {
                val canBack = single || Wizard.back(step) != null || c.store.setupComplete
                if (canBack) IconButton(onClick = { c.back() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } else Spacer(Modifier.size(48.dp))
                if (!single && step != Step.WELCOME) {
                    LinearProgressIndicator(progress = { Wizard.progress(step) }, modifier = Modifier.weight(1f).padding(horizontal = 12.dp).height(6.dp).clip(CircleShape),
                        trackColor = MaterialTheme.colorScheme.surfaceContainerHigh)
                    Text("${step.ordinal} / ${Step.entries.size - 1}", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(end = 12.dp))
                }
            }
        },
        bottomBar = {
            Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 24.dp, vertical = 16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp), content = bottom)
        },
    ) { pad ->
        Column(Modifier.fillMaxSize().padding(pad).imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp)) {
            VSpace(8.dp)
            if (title != null) Text(title, style = MaterialTheme.typography.headlineMedium)
            if (subtitle != null) { VSpace(8.dp); Text(subtitle, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            VSpace(24.dp)
            body()
            if (msg != null) { VSpace(16.dp); ErrorText(msg) }
            VSpace(24.dp)
        }
    }
}

/** Continue in the wizard; Done when the step was opened on its own. */
@Composable
private fun ColumnScope.NextButton(c: SetupController, step: Step, single: Boolean, enabled: Boolean, label: String = "Continue") {
    Button(onClick = { if (single) c.openStatus() else c.continueFrom(step) }, enabled = single || enabled,
        modifier = Modifier.fillMaxWidth().height(52.dp)) { Text(if (single) "Done" else label) }
}

// ---- 1. Welcome ----

@Composable
private fun Welcome(c: SetupController, single: Boolean) {
    StepLayout(c, Step.WELCOME, single, null, null, bottom = {
        Button(onClick = { c.continueFrom(Step.WELCOME) }, modifier = Modifier.fillMaxWidth().height(52.dp)) { Text("Get started") }
    }) {
        VSpace(24.dp)
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            AppIcon(112.dp)
            VSpace(28.dp)
            Text("Welcome to PhoneBridge", style = MaterialTheme.typography.headlineMedium, textAlign = TextAlign.Center)
            VSpace(12.dp)
            Text("Your esp-auto board will see this phone's screen and tap it for you. You give it tasks on the website; this app just sets everything up, once.",
                style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
        }
        VSpace(32.dp)
        SectionCard {
            listOf("Connect to your server", "Allow a few permissions", "Pair the board over Bluetooth", "Put the board on Wi-Fi", "Turn on screen sharing")
                .forEachIndexed { i, s ->
                    Row(Modifier.padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(28.dp).clip(CircleShape).then(Modifier), contentAlignment = Alignment.Center) {
                            Canvas(Modifier.fillMaxSize()) { drawCircle(Brand.Indigo) }
                            Text("${i + 1}", style = MaterialTheme.typography.labelLarge, color = Brand.Cyan)
                        }
                        Spacer(Modifier.width(14.dp))
                        Text(s, style = MaterialTheme.typography.bodyLarge)
                    }
                }
        }
        VSpace(12.dp)
        Text("Takes about three minutes.", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (BuildConfig.DEBUG) { VSpace(24.dp); SimulateSwitch(c) }
    }
}

@Composable
fun SimulateSwitch(c: SetupController) {
    var on by remember { mutableStateOf(c.simulated) }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text("Simulate board and server", style = MaterialTheme.typography.titleSmall)
            Text("Debug build: walk through setup without the new firmware.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Switch(checked = on, onCheckedChange = { on = it; c.setSimulated(it) })
    }
}

// ---- 2. Server ----

@Composable
private fun Server(c: SetupController, host: Host, single: Boolean) {
    val facts by c.facts.collectAsState()
    StepLayout(c, Step.SERVER, single, "Connect to your server",
        "On the esp-auto website, open Phones → Add phone, create it, then scan the QR code it shows.", bottom = {
            NextButton(c, Step.SERVER, single, facts.paired)
        }) {
        val p = c.pairing()
        if (p != null) {
            SectionCard { StatusLine(Health.OK, "Connected", "${p.origin}\nRig ${p.rigId}") }
            VSpace(8.dp)
            TextButton(onClick = { host.scanQr() }) { Text("Scan a different code") }
        } else {
            Button(onClick = { host.scanQr() }, modifier = Modifier.fillMaxWidth().height(56.dp)) { Text("Scan QR code") }
        }
        VSpace(16.dp)
        Tip("Google's code scanner reads the code. PhoneBridge never gets access to your camera.")
    }
}

// ---- 3. Permissions ----

@Composable
private fun PermissionsStep(c: SetupController, host: Host, single: Boolean) {
    val ctx = LocalContext.current
    val facts by c.facts.collectAsState()
    val tick by c.ticks.collectAsState()
    val rows = remember(tick) { Permissions.rows(ctx, c.store) }
    StepLayout(c, Step.PERMISSIONS, single, "Permissions", "Each one has a reason. You can change them later in Settings.", bottom = {
        if (!facts.requiredPermissions) Text("Nearby devices and Notifications are needed to continue.", style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        NextButton(c, Step.PERMISSIONS, single, facts.requiredPermissions)
    }) {
        SectionCard {
            rows.forEachIndexed { i, r ->
                if (i > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant, modifier = Modifier.padding(horizontal = 16.dp))
                PermissionLine(r, host, c)
            }
        }
    }
}

@Composable
private fun PermissionLine(r: PermissionRow, host: Host, c: SetupController) {
    val ctx = LocalContext.current
    val health = when (r.granted) { true -> Health.OK; false -> if (r.required) Health.WARN else Health.NEUTRAL; null -> Health.NEUTRAL }
    Column {
        StatusLine(health, r.title + if (r.required) "" else "  ·  optional", r.why, action = if (r.granted == true) null else {
            {
                FilledTonalButton(onClick = {
                    when {
                        r.runtime.isNotEmpty() && !Permissions.has(ctx, r.runtime) -> host.requestPermissions(r.runtime)
                        r.intent != null -> { host.open(r.intent); if (r.id == PermissionRow.Id.BACKGROUND_POWER) c.backgroundPowerOpened() }
                    }
                }) { Text(if (r.granted == null) "Open" else "Grant") }
            }
        })
        if (r.tip != null && r.granted != true) {
            Text(r.tip, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(start = 52.dp, end = 16.dp))
            if (r.id == PermissionRow.Id.LAYOUT) TextButton(onClick = { host.open(Permissions.appDetails(ctx)) }, modifier = Modifier.padding(start = 40.dp)) { Text("Open App info") }
            else VSpace(10.dp)
        }
    }
}

// ---- 4. Find your board ----

@Composable
private fun FindBoard(c: SetupController, host: Host, single: Boolean) {
    val board by c.board.collectAsState()
    val found by board.found.collectAsState()
    val scanning by board.scanning.collectAsState()
    DisposableEffect(board) { c.startScan(); onDispose { c.stopScan() } }
    StepLayout(c, Step.FIND_BOARD, single, "Find your board", "Plug the board into USB power and keep it within a few metres of this phone.", bottom = {
        OutlinedButton(onClick = { c.stopScan(); c.startScan() }, modifier = Modifier.fillMaxWidth().height(52.dp)) { Text("Search again") }
    }) {
        if (!board.bluetoothOn()) {
            ErrorText("Bluetooth is off.")
            VSpace(12.dp)
            Button(onClick = { host.open(Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE)) }) { Text("Turn on Bluetooth") }
            return@StepLayout
        }
        SectionCard {
            if (scanning) StatusLine(Health.WORKING, "Looking for boards…", "Boards show up here as PhoneBridge-…")
            else if (found.isEmpty()) StatusLine(Health.NEUTRAL, "No boards found", "Is it powered on and nearby? Then search again.")
            found.forEach { b ->
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant, modifier = Modifier.padding(horizontal = 16.dp))
                Row(Modifier.fillMaxWidth().clickable { c.choose(b) }.padding(horizontal = 16.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                    AppIcon(36.dp)
                    Spacer(Modifier.width(14.dp))
                    Column(Modifier.weight(1f)) {
                        Text(b.name, style = MaterialTheme.typography.titleMedium)
                        Text(if (b.bonded) "Already paired with this phone" else "Ready to pair", style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    b.rssi?.let { SignalBars(WifiList.bars(it)) }
                }
            }
        }
    }
}

// ---- 5. Pair ----

@Composable
private fun Pair(c: SetupController, single: Boolean) {
    val facts by c.facts.collectAsState()
    val busy by c.busy.collectAsState()
    val name = c.store.boardName ?: "your board"
    StepLayout(c, Step.PAIR, single, "Pair with $name", "The board becomes a Bluetooth touchscreen and keyboard for this phone. That's how it taps.", bottom = {
        if (!facts.boardBonded) Button(onClick = { c.pair() }, enabled = busy == null, modifier = Modifier.fillMaxWidth().height(52.dp)) { Text("Pair") }
        else NextButton(c, Step.PAIR, single, true)
        TextButton(onClick = { c.openWizardAt(Step.FIND_BOARD) }, modifier = Modifier.fillMaxWidth()) { Text("Choose a different board") }
    }) {
        SectionCard {
            when {
                facts.boardBonded -> StatusLine(Health.OK, "Paired", name)
                busy == "pair" -> StatusLine(Health.WORKING, "Pairing…", "Accept the request Android shows")
                else -> StatusLine(Health.NEUTRAL, "Not paired yet", name)
            }
        }
        VSpace(16.dp)
        Tip("Android will ask to pair with $name. If it offers to share contacts and call history, leave that off: the board doesn't need them.")
    }
}

// ---- 6. Wi-Fi ----

@Composable
private fun WifiStep(c: SetupController, single: Boolean) {
    val facts by c.facts.collectAsState()
    val board by c.board.collectAsState()
    val link by board.link.collectAsState()
    val status by board.status.collectAsState()
    val networks by board.networks.collectAsState()
    val linkError by board.error.collectAsState()
    val busy by c.busy.collectAsState()
    var joining by remember { mutableStateOf<WifiNetwork?>(null) }
    var other by remember { mutableStateOf(false) }
    var showList by remember { mutableStateOf(single) }
    LaunchedEffect(board) { c.ensureLink() }
    var scanned by remember { mutableStateOf(false) }
    // Never an endless spinner: after 20 s without a link, say so and offer Retry.
    var slow by remember { mutableStateOf(false) }
    var slowKey by remember { mutableStateOf(0) }
    LaunchedEffect(link, slowKey) { slow = false; if (link != LinkState.READY) { kotlinx.coroutines.delay(20_000); slow = true } }
    LaunchedEffect(link, showList, status?.wifi) {
        // One automatic scan per visit; the refresh button scans again.
        if (!scanned && link == LinkState.READY && networks == null && (showList || status?.wifi != WifiState.CONNECTED)) { scanned = true; c.scanWifi() }
    }
    val name = c.store.boardName ?: "the board"
    StepLayout(c, Step.WIFI, single, "Put the board on Wi-Fi", "The board talks to the cloud over Wi-Fi. Choose a 2.4 GHz network.", bottom = {
        NextButton(c, Step.WIFI, single, facts.wifiConnected)
    }) {
        if (link != LinkState.READY) {
            SectionCard {
                if (link == LinkState.FAILED) StatusLine(Health.ERROR, "Can't reach $name", linkError) { FilledTonalButton(onClick = { c.retryLink() }) { Text("Retry") } }
                else if (slow) StatusLine(Health.WARN, "Still connecting to $name", (linkError?.let { "$it. " } ?: "") +
                    "Make sure the board is powered and nearby. If it keeps failing, unplug the board for a few seconds.") {
                    FilledTonalButton(onClick = { slowKey++; c.retryLink() }) { Text("Retry") }
                }
                else StatusLine(Health.WORKING, "Connecting to $name…", linkError?.let { "Retrying: $it" } ?: "Over Bluetooth")
            }
            return@StepLayout
        }
        val s = status
        SectionCard {
            when (s?.wifi) {
                WifiState.CONNECTED -> StatusLine(Health.OK, "Connected to ${s.ssid ?: "Wi-Fi"}", listOfNotNull(s.ip, s.rssi?.let { "signal ${WifiList.bars(it)}/4" }).joinToString(" · ")) {
                    if (!showList) TextButton(onClick = { showList = true }) { Text("Change") }
                }
                WifiState.CONNECTING -> StatusLine(Health.WORKING, "Joining ${s.ssid ?: "network"}…", "This takes a few seconds")
                WifiState.FAILED -> StatusLine(Health.ERROR, "Couldn't join", WifiList.explain(s.err))
                else -> StatusLine(Health.NEUTRAL, "Not on Wi-Fi yet", "Choose a network below")
            }
        }
        if (joining != null || other) {
            VSpace(16.dp)
            JoinCard(joining, onCancel = { joining = null; other = false }) { ssid, pw ->
                joining = null; other = false; showList = false
                c.joinWifi(ssid, pw)
            }
        } else if (s?.wifi != WifiState.CONNECTED || showList) {
            VSpace(16.dp)
            SectionCard {
                Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("Networks the board can see", style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                    IconButton(onClick = { c.scanWifi() }, enabled = busy == null) { Icon(Icons.Filled.Refresh, "Scan again") }
                }
                val list = networks
                if (list == null) StatusLine(Health.WORKING, "Scanning…", null)
                else if (list.isEmpty()) StatusLine(Health.NEUTRAL, "No networks found", "Tap refresh to scan again")
                else WifiList.tidy(list).forEach { n ->
                    Row(Modifier.fillMaxWidth().clickable { joining = n }.padding(horizontal = 16.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                        SignalBars(WifiList.bars(n.rssi))
                        Spacer(Modifier.width(16.dp))
                        Text(n.ssid, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                        if (n.secure) Icon(Icons.Filled.Lock, "Secured", Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant, modifier = Modifier.padding(horizontal = 16.dp))
                Text("Other network…", style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.fillMaxWidth().clickable { other = true }.padding(horizontal = 16.dp, vertical = 16.dp))
            }
        }
    }
}

/**
 * Network name (for "Other network") and password, inline in the step rather than in a dialog: on the iQOO, Gboard
 * attached to a dead fallback connection inside a Compose dialog window and typed characters never arrived.
 */
@Composable
private fun JoinCard(net: WifiNetwork?, onCancel: () -> Unit, onJoin: (String, String) -> Unit) {
    var ssid by rememberSaveable(net?.ssid) { mutableStateOf(net?.ssid ?: "") }
    var pw by remember(net?.ssid) { mutableStateOf("") }
    var show by remember { mutableStateOf(false) }
    val other = net == null
    val needsPw = net?.secure ?: true
    val ok = WifiList.canJoin(ssid, pw, secure = needsPw, other = other)
    // No autofocus: a programmatic keyboard request while the card animates in left Gboard stuck invisible on the
    // iQOO (ImeTracker: shown, then every request cancelled at PHASE_CLIENT_APPLY_ANIMATION). The user taps the field.
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val view = LocalView.current
    val ctx = LocalContext.current
    SectionCard {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(net?.ssid ?: "Other network", style = MaterialTheme.typography.titleMedium)
            if (other) OutlinedTextField(ssid, { ssid = it }, label = { Text("Network name") }, singleLine = true,
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Next),
                modifier = Modifier.fillMaxWidth().focusRequester(focus))
            if (needsPw) OutlinedTextField(pw, { pw = it },
                label = { Text(if (other) "Password (empty for an open network)" else "Password") }, singleLine = true,
                visualTransformation = if (show) VisualTransformation.None else PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = if (show) KeyboardType.Text else KeyboardType.Password,
                    autoCorrectEnabled = false, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { if (ok) onJoin(ssid.trim(), pw) }),
                trailingIcon = { TextButton(onClick = { show = !show }) { Text(if (show) "Hide" else "Show") } },
                modifier = Modifier.fillMaxWidth().then(if (other) Modifier else Modifier.focusRequester(focus)))
            Text("The password goes to the board over the encrypted Bluetooth link. PhoneBridge doesn't keep it.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            // The paired board is a Bluetooth keyboard, so Gboard may show only its slim bar instead of the keys.
            Text("Keyboard not showing? The board counts as a hardware keyboard, so your phone may show only a slim bar. " +
                "Tap the ⌨ keyboard icon on that bar, or use the buttons below.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = {
                    runCatching { focus.requestFocus() }
                    keyboard?.show()
                    view.windowInsetsController?.show(android.view.WindowInsets.Type.ime())
                }) { Text("Show keyboard") }
                TextButton(onClick = { ctx.getSystemService(android.view.inputmethod.InputMethodManager::class.java)?.showInputMethodPicker() }) { Text("Choose keyboard") }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End)) {
                TextButton(onClick = onCancel) { Text("Cancel") }
                Button(onClick = { onJoin(ssid.trim(), pw) }, enabled = ok) { Text("Join") }
            }
        }
    }
}

// ---- 7. Cloud ----

@Composable
private fun Cloud(c: SetupController, single: Boolean) {
    val facts by c.facts.collectAsState()
    val p by c.cloud.collectAsState()
    LaunchedEffect(Unit) { c.ensureLink(); if (!facts.cloudOnline) c.connectCloud() }
    StepLayout(c, Step.CLOUD, single, "Connect to the cloud", "The board gets its own key and connects to your server, so the website can reach it.", bottom = {
        if (p.error != null || (single && p.stage != CloudProgress.Stage.TOKEN && p.stage != CloudProgress.Stage.SENDING && p.stage != CloudProgress.Stage.BOARD_CONNECTING && p.stage != CloudProgress.Stage.CONFIRMING))
            OutlinedButton(onClick = { c.connectCloud() }, modifier = Modifier.fillMaxWidth().height(52.dp)) { Text(if (p.error != null) "Try again" else "Reconnect") }
        NextButton(c, Step.CLOUD, single, facts.cloudOnline)
    }) {
        val stages = listOf(
            CloudProgress.Stage.TOKEN to "Get a key for the board",
            CloudProgress.Stage.SENDING to "Send it to the board",
            CloudProgress.Stage.BOARD_CONNECTING to "Board connects to the server",
            CloudProgress.Stage.CONFIRMING to "Server sees the board",
        )
        val allDone = p.stage == CloudProgress.Stage.DONE || (p.stage == CloudProgress.Stage.IDLE && facts.cloudOnline)
        SectionCard {
            stages.forEach { (st, label) ->
                val h = when {
                    allDone || p.stage > st -> Health.OK
                    p.stage == st && p.error != null -> Health.ERROR
                    p.stage == st -> Health.WORKING
                    else -> Health.NEUTRAL
                }
                StatusLine(h, label, null)
            }
        }
        if (p.error != null) { VSpace(16.dp); ErrorText(p.error) }
    }
}

// ---- 8. Screen sharing ----

@Composable
private fun Sharing(c: SetupController, host: Host, single: Boolean) {
    val facts by c.facts.collectAsState()
    StepLayout(c, Step.SHARING, single, "Turn on screen sharing", "The agent sees the screen through screen sharing. Frames go only to your server, only when it asks.", bottom = {
        if (!facts.sharing) Button(onClick = { host.startSharing() }, modifier = Modifier.fillMaxWidth().height(52.dp)) { Text("Start screen sharing") }
        else NextButton(c, Step.SHARING, single, true)
    }) {
        SectionCard {
            if (facts.sharing) StatusLine(Health.OK, "Screen sharing is on", "You'll see it in the notifications")
            else StatusLine(Health.NEUTRAL, "Screen sharing is off", null)
        }
        VSpace(16.dp)
        Tip("Android asks every time sharing starts. Choose to share the entire screen.")
        VSpace(10.dp)
        Tip("If the phone locks, sharing stops. PhoneBridge then shows a notification: tap it to resume.")
    }
}

// ---- 9. Watch this ----

private sealed interface TapUi {
    data object Idle : TapUi
    data object Sending : TapUi
    data object Waiting : TapUi
    data object Hit : TapUi
    data class Miss(val why: String) : TapUi
}

@Composable
private fun TestTap(c: SetupController, host: Host, single: Boolean) {
    val facts by c.facts.collectAsState()
    val scope = rememberCoroutineScope()
    var ui by remember { mutableStateOf<TapUi>(if (facts.testTapPassed) TapUi.Hit else TapUi.Idle) }
    var center by remember { mutableStateOf(Offset.Zero) }
    var radiusPx by remember { mutableStateOf(0f) }
    StepLayout(c, Step.TEST_TAP, single, "Watch this", "The board will tap the target, through the cloud, just like a task would.", bottom = {
        if (ui == TapUi.Hit) NextButton(c, Step.TEST_TAP, single, true)
        else {
            Button(onClick = {
                scope.launch {
                    val (w, h) = host.realScreenSize()
                    ui = TapUi.Sending
                    // Listen before sending, so a fast tap isn't missed.
                    val touch = async(start = CoroutineStart.UNDISPATCHED) {
                        withTimeoutOrNull(8_000) { TouchProbe.touches.first { c.simulated || (it.device ?: "").startsWith("PhoneBridge") } }
                    }
                    val ack = try { c.sendTestTap((center.x / w).toDouble(), (center.y / h).toDouble()) } catch (e: Exception) {
                        touch.cancel(); ui = TapUi.Miss(e.message ?: "The tap couldn't be sent"); return@launch
                    }
                    if (!ack.ok) { touch.cancel(); ui = TapUi.Miss(explainAck(ack.err)); return@launch }
                    ui = TapUi.Waiting
                    val t = touch.await()
                    ui = when {
                        t == null -> TapUi.Miss("The tap didn't arrive. Is the board connected to this phone over Bluetooth?")
                        TapCheck.hit(TapCheck.Target((center.x / w).toDouble(), (center.y / h).toDouble(), (radiusPx / w).toDouble()),
                            (t.rawX / w).toDouble(), (t.rawY / h).toDouble(), w.toDouble() / h) -> { c.testTapPassed(); TapUi.Hit }
                        else -> TapUi.Miss("It tapped at ${(100 * t.rawX / w).toInt()}%, ${(100 * t.rawY / h).toInt()}% of the screen, off the target. Try again.")
                    }
                }
            }, enabled = ui != TapUi.Sending && ui != TapUi.Waiting, modifier = Modifier.fillMaxWidth().height(52.dp)) { Text(if (ui is TapUi.Miss) "Try again" else "Tap it") }
            TextButton(onClick = { c.continueFrom(Step.TEST_TAP) }, modifier = Modifier.fillMaxWidth()) { Text("Skip for now") }
        }
    }) {
        Box(Modifier.fillMaxWidth().height(260.dp), contentAlignment = Alignment.Center) {
            Target(ui, Modifier.size(120.dp).onGloballyPositioned {
                val p = it.positionOnScreen()
                center = Offset(p.x + it.size.width / 2f, p.y + it.size.height / 2f)
                radiusPx = it.size.width / 2f
            })
        }
        when (val u = ui) {
            TapUi.Idle -> Text("Press Tap it and watch the target.", style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            TapUi.Sending -> StatusLine(Health.WORKING, "Sending the tap…", null)
            TapUi.Waiting -> StatusLine(Health.WORKING, "Watching for the tap…", null)
            TapUi.Hit -> StatusLine(Health.OK, "It landed on the target", "Your board can tap this phone.")
            is TapUi.Miss -> ErrorText(u.why)
        }
        if (c.simulated && ui != TapUi.Hit) { VSpace(12.dp); Tip("Simulated board: after pressing Tap it, tap the target yourself.") }
    }
}

private fun explainAck(err: String?) = when (err) {
    "ble_disconnected" -> "The board isn't connected to this phone over Bluetooth"
    "busy" -> "The board is busy. Try again in a moment."
    "paused" -> "This rig is paused on the website"
    "unsupported_in_mode" -> "The board isn't in touch mode"
    "timeout" -> "The board didn't answer in time"
    else -> "The board couldn't tap (${err ?: "unknown error"})"
}

@Composable
private fun Target(ui: TapUi, modifier: Modifier) {
    val pulse = rememberInfiniteTransition(label = "pulse")
    val k by pulse.animateFloat(0.85f, 1.15f, infiniteRepeatable(tween(700), RepeatMode.Reverse), label = "k")
    val hit = ui == TapUi.Hit
    val waiting = ui == TapUi.Waiting || ui == TapUi.Sending
    Canvas(modifier) {
        val r = size.minDimension / 2
        val col = if (hit) Brand.Ok else Brand.Cyan
        drawCircle(col.copy(alpha = 0.18f), r * (if (waiting) k else 1f).coerceAtMost(1f))
        drawCircle(col.copy(alpha = 0.55f), r * 0.68f, style = Stroke(r * 0.07f))
        drawCircle(col, r * 0.42f, style = Stroke(r * 0.08f))
        drawCircle(col, r * 0.2f)
    }
}

// ---- 10. Ready ----

@Composable
private fun Ready(c: SetupController, host: Host) {
    val url = c.website()
    StepLayout(c, Step.READY, false, null, null, bottom = {
        Button(onClick = { c.continueFrom(Step.READY) }, modifier = Modifier.fillMaxWidth().height(52.dp)) { Text("Done") }
    }) {
        VSpace(24.dp)
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            AppIcon(96.dp)
            VSpace(24.dp)
            Text("You're all set", style = MaterialTheme.typography.headlineMedium)
            VSpace(12.dp)
            Text("Give your phone tasks at", style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            VSpace(4.dp)
            Text(url.removePrefix("https://"), style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.primary, textAlign = TextAlign.Center)
            VSpace(20.dp)
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                FilledTonalButton(onClick = { host.openUrl(url) }) { Text("Open website") }
                OutlinedButton(onClick = { host.shareUrl(url) }) { Text("Share link") }
            }
        }
        VSpace(32.dp)
        Tip("Open the website on your laptop or another phone, type what this phone should do, and watch it happen. Keep screen sharing on while tasks run.")
    }
}
