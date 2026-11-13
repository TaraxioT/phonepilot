package pb.app.ui

import android.bluetooth.BluetoothAdapter
import android.content.Intent
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionOnScreen
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import pb.app.BuildConfig
import pb.app.board.LinkState
import pb.app.setup.BoardSearch
import pb.app.setup.CloudProgress
import pb.app.setup.PermissionRow
import pb.app.setup.Permissions
import pb.app.setup.SetupController
import pb.core.setup.Facts
import pb.core.setup.RowState
import pb.core.setup.Step
import pb.core.setup.TapCheck
import pb.core.setup.WifiList
import pb.core.setup.WifiNetwork
import pb.core.setup.WifiState
import pb.core.setup.Wizard

/** Setup: before pairing the scan hero, then the self-advancing checklist, then Ready. */
@Composable
fun WizardScreen(c: SetupController, host: Host) {
    val facts by c.facts.collectAsState()
    val step by c.step.collectAsState()
    when {
        !facts.paired -> PairHero(c, host, single = false)
        step == Step.READY -> ReadyScreen(c, host)
        else -> ChecklistScreen(c, host, facts, step)
    }
}

/** One step opened on its own from the status screen. */
@Composable
fun SinglePage(c: SetupController, host: Host, step: Step) {
    when (step) {
        Step.SERVER -> PairHero(c, host, single = true)
        Step.PERMISSIONS -> Page(c, "Permissions", "Each one has a reason. Optional ones help screen sharing stay on.") { PermissionList(c, host) }
        Step.WIFI -> Page(c, "Wi-Fi", "Move the board to another network. It needs 2.4 GHz.") { WifiPanel(c, change = true) }
        Step.CLOUD -> Page(c, "Cloud", "The board gets a fresh key and reconnects to your server.") { Card { CloudPanel(c, single = true) } }
        else -> LaunchedEffect(step) { c.openStatus() }
    }
}

/** A plain page with a back arrow: Settings-style single steps. */
@Composable
fun Page(c: SetupController, title: String, subtitle: String?, body: @Composable ColumnScope.() -> Unit) {
    val msg by c.message.collectAsState()
    Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding().verticalScroll(rememberScrollState())
        .padding(horizontal = Console.Space.s16, vertical = Console.Space.s8), verticalArrangement = Arrangement.spacedBy(Console.Space.s16)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = { c.back() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back", tint = Console.ink) }
            Text(title, style = ConsoleType.title, color = Console.ink)
        }
        if (subtitle != null) Text(subtitle, style = ConsoleType.body, color = Console.ink2)
        body()
        ErrorText(msg)
        VSpace(Console.Space.s24)
    }
}

// ---- Server: the pairing hero ----

@Composable
private fun PairHero(c: SetupController, host: Host, single: Boolean) {
    val p = c.pairing()
    Hero(bottom = {
        SecondaryButton("Scan here instead", onClick = { host.scanQr() })
        Text("Google's code scanner reads the code; PhoneBridge never gets the camera.", style = ConsoleType.small, color = Console.ink2,
            textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
    }) {
            if (single) IconButton(onClick = { c.back() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back", tint = Console.ink) }
            else VSpace(Console.Space.s48)
            VSpace(Console.Space.s32)
            AppIcon(88.dp)
            VSpace(Console.Space.s32)
            Legend("PhoneBridge · step 1")
            VSpace(Console.Space.s8)
            Text("Scan the code on the website with your camera", style = ConsoleType.display, color = Console.ink)
            VSpace(Console.Space.s16)
            Text("On the website, choose Add phone. Point this phone's camera app at the code and tap the link: PhoneBridge opens and sets itself up.",
                style = ConsoleType.body, color = Console.ink2)
            if (p != null) {
                VSpace(Console.Space.s24)
                Lamp(LampState.OK, "Connected", p.origin.removePrefix("https://") + " · " + p.rigId)
            }
            if (BuildConfig.DEBUG && !single) { VSpace(Console.Space.s32); SimulateSwitch(c) }
    }
}

/** The brand-gradient screen (pairing and Ready only): scrolling content, buttons pinned to the bottom. */
@Composable
private fun Hero(bottom: @Composable ColumnScope.() -> Unit, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxSize().background(Console.brandGradient()).statusBarsPadding().navigationBarsPadding()) {
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = Console.Space.s24, vertical = Console.Space.s16),
            content = content)
        Column(Modifier.fillMaxWidth().padding(horizontal = Console.Space.s24, vertical = Console.Space.s16),
            verticalArrangement = Arrangement.spacedBy(Console.Space.s8), content = bottom)
    }
}

// ---- The checklist ----

@Composable
private fun ChecklistScreen(c: SetupController, host: Host, facts: Facts, step: Step) {
    val msg by c.message.collectAsState()
    val scroll = rememberScrollState()
    Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding().verticalScroll(scroll)
        .padding(horizontal = Console.Space.s16, vertical = Console.Space.s16), verticalArrangement = Arrangement.spacedBy(Console.Space.s16)) {
        BrandHeader(legend = "Setup", title = "Setting up this phone")
        Text("Each row ticks itself. You only tap where Android asks you to.", style = ConsoleType.small, color = Console.ink2)
        Checklist(Step.entries.filter { it != Step.READY }.map { s -> item(c, host, facts, s, step) })
        if (step != Step.PERMISSIONS && step != Step.BOARD && step != Step.WIFI) ErrorText(msg) // those show it inline
        if (BuildConfig.DEBUG) Card { SimulateSwitch(c) }
    }
}

@Composable
private fun item(c: SetupController, host: Host, f: Facts, s: Step, current: Step): ChecklistItem {
    val state = Wizard.state(s, f)
    val cloud by c.cloud.collectAsState()
    val search by c.search.collectAsState()
    val msg by c.message.collectAsState()
    val lamp = when (state) {
        RowState.DONE -> LampState.OK
        RowState.PENDING -> LampState.OFF
        RowState.CURRENT -> when {
            s == Step.CLOUD && cloud.error != null -> LampState.DANGER
            s == Step.BOARD && search == BoardSearch.FAILED -> LampState.DANGER
            s == Step.PERMISSIONS && msg != null -> LampState.DANGER
            else -> LampState.WORKING
        }
    }
    val value = when (state) {
        RowState.DONE -> doneValue(c, f, s)
        RowState.CURRENT -> when (s) {
            Step.PERMISSIONS -> if (msg != null) "Not allowed yet" else "Press Allow, then answer Android"
            Step.BOARD -> when (search) {
                BoardSearch.BLUETOOTH_OFF -> "Bluetooth is off"
                BoardSearch.CHOOSE -> "Choose your board"
                BoardSearch.NONE_FOUND -> "No board found yet"
                BoardSearch.PAIRING -> s.human
                BoardSearch.FAILED -> "Pairing didn't finish"
                else -> "Looking for your board…"
            }
            Step.CLOUD -> if (cloud.error != null) "Couldn't connect" else "Connecting the board to your server…"
            Step.TEST_TAP -> "Watch the target"
            else -> s.human ?: "Working…"
        }
        RowState.PENDING -> null
    }
    return ChecklistItem(s.name, s.title, lamp, value, current = s == current, content = when (s) {
        Step.SERVER -> null
        Step.PERMISSIONS -> { { PermissionsPanel(c, host, f) } }
        Step.BOARD -> { { BoardPanel(c, host) } }
        Step.WIFI -> { { WifiPanel(c, change = false) } }
        Step.CLOUD -> { { CloudPanel(c, single = false) } }
        Step.SHARING -> { { SharingPanel(c, host) } }
        Step.TEST_TAP -> { { TestTapPanel(c, host) } }
        Step.READY -> null
    })
}

private fun doneValue(c: SetupController, f: Facts, s: Step): String? = when (s) {
    Step.SERVER -> c.pairing()?.let { it.origin.removePrefix("https://") + " · " + it.rigId }
    Step.PERMISSIONS -> if (f.optionalPermissions) "All allowed" else "Required allowed"
    Step.BOARD -> c.store.boardName ?: "Paired"
    Step.WIFI -> c.board.value.status.value?.ssid ?: "Connected"
    Step.CLOUD -> "Online"
    Step.SHARING -> "On"
    Step.TEST_TAP -> if (f.testTapPassed) "Landed on target" else "Skipped"
    Step.READY -> null
}

// ---- Permissions ----

@Composable
private fun PermissionsPanel(c: SetupController, host: Host, f: Facts) {
    val msg by c.message.collectAsState()
    if (!f.permissionsAsked) {
        Text("Nearby devices and notifications are needed. Battery, background power and screen layout keep sharing running. " +
            "One press asks for each in turn.", style = ConsoleType.small, color = Console.ink2)
    } else {
        Text("Nearby devices and Notifications are still off. PhoneBridge can't find the board without them.", style = ConsoleType.small, color = Console.ink2)
    }
    ErrorText(msg)
    PrimaryButton("Allow", onClick = { host.allowPermissions() })
}

/** The review page: every permission with its own fix. */
@Composable
private fun PermissionList(c: SetupController, host: Host) {
    val ctx = LocalContext.current
    val tick by c.ticks.collectAsState()
    val rows = remember(tick) { Permissions.rows(ctx, c.store) }
    Card(padded = false) {
        rows.forEachIndexed { i, r ->
            if (i > 0) LineDivider(Modifier.padding(horizontal = Console.Space.s16))
            val lamp = when (r.granted) { true -> LampState.OK; false -> if (r.required) LampState.WARN else LampState.OFF; null -> LampState.OFF }
            StatusRow(lamp, r.title + if (r.required) "" else " · optional", r.why, action = if (r.granted == true) null else {
                {
                    SecondaryButton(if (r.granted == null) "Open" else "Allow", compact = true, onClick = {
                        when {
                            r.runtime.isNotEmpty() && !Permissions.has(ctx, r.runtime) -> host.requestPermissions(r.runtime)
                            r.id == PermissionRow.Id.LAYOUT -> host.openAny(Permissions.accessibilityIntents(ctx))
                            r.intent != null -> { if (host.open(r.intent) && r.id == PermissionRow.Id.BACKGROUND_POWER) { c.store.backgroundPowerOpened = true; c.refresh() } }
                        }
                    })
                }
            })
            if (r.tip != null && r.granted != true) {
                Text(r.tip, style = ConsoleType.small, color = Console.ink2, modifier = Modifier.padding(start = 44.dp, end = Console.Space.s16, bottom = Console.Space.s8))
                if (r.id == PermissionRow.Id.LAYOUT) LinkButton("Open App info", onClick = { host.open(Permissions.appDetails(ctx)) }, modifier = Modifier.padding(start = 32.dp))
            }
        }
    }
}

// ---- Board ----

@Composable
private fun BoardPanel(c: SetupController, host: Host) {
    val board by c.board.collectAsState()
    val found by board.found.collectAsState()
    val search by c.search.collectAsState()
    val msg by c.message.collectAsState()
    val chosen = c.store.boardName
    when (search) {
        BoardSearch.BLUETOOTH_OFF -> {
            Text("Bluetooth is off.", style = ConsoleType.small, color = Console.ink2)
            PrimaryButton("Turn on Bluetooth", onClick = { host.open(Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE)) })
        }
        BoardSearch.PAIRING -> {
            Lamp(LampState.WORKING, "Pairing", chosen)
            Text("Accept the pairing request Android shows. If it offers to share contacts and call history, leave that off: the board doesn't need them.",
                style = ConsoleType.small, color = Console.ink2)
        }
        BoardSearch.FAILED -> {
            ErrorText(msg ?: "Pairing didn't finish")
            PrimaryButton(if (chosen != null) "Pair with $chosen" else "Search again", onClick = { if (chosen != null) c.pair() else c.searchAgain() })
            LinkButton("Choose another board", onClick = { c.chooseAnother() })
        }
        BoardSearch.NONE_FOUND -> {
            Text("No board found. Is it plugged into USB power and within a few metres?", style = ConsoleType.small, color = Console.ink2)
            SecondaryButton("Search again", onClick = { c.searchAgain() })
        }
        BoardSearch.CHOOSE -> {
            Text("More than one board is nearby. Which one is yours?", style = ConsoleType.small, color = Console.ink2)
            BoardList(c, found)
        }
        BoardSearch.SEARCHING, BoardSearch.IDLE -> {
            if (search == BoardSearch.IDLE && chosen != null) {
                Text("Pair with $chosen to continue.", style = ConsoleType.small, color = Console.ink2)
                PrimaryButton("Pair with $chosen", onClick = { c.pair() })
                LinkButton("Choose another board", onClick = { c.chooseAnother() })
            } else {
                Lamp(LampState.WORKING, "Searching", if (found.isEmpty()) "boards show up as PhoneBridge-…" else "${found.size} found")
                Text("Plug the board into USB power and keep it within a few metres of this phone.", style = ConsoleType.small, color = Console.ink2)
                if (search == BoardSearch.IDLE) SecondaryButton("Search", onClick = { c.searchAgain() })
            }
        }
    }
}

@Composable
private fun BoardList(c: SetupController, found: List<pb.app.board.FoundBoard>) {
    Column(Modifier.fillMaxWidth().background(Console.surface, Console.shapeMd)) {
        found.forEachIndexed { i, b ->
            if (i > 0) LineDivider()
            Row(Modifier.fillMaxWidth().heightIn(min = Console.touchTarget).clickable { c.choose(b) }.padding(horizontal = Console.Space.s12, vertical = Console.Space.s12),
                verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(Console.lampSize).background(Console.board, Console.shapePill))
                Spacer(Modifier.width(Console.Space.s12))
                Column(Modifier.weight(1f)) {
                    Text(b.name, style = ConsoleType.bodyStrong, color = Console.ink)
                    Text(if (b.bonded) "Already paired with this phone" else "Ready to pair", style = ConsoleType.small, color = Console.ink2)
                }
                b.rssi?.let { SignalBars(WifiList.bars(it), color = Console.board) }
            }
        }
    }
}

// ---- Wi-Fi ----

/** The board's Wi-Fi. In the checklist ([change] = false) it preselects a network and asks only for the password. */
@Composable
private fun WifiPanel(c: SetupController, change: Boolean) {
    val board by c.board.collectAsState()
    val link by board.link.collectAsState()
    val status by board.status.collectAsState()
    val networks by board.networks.collectAsState()
    val linkError by board.error.collectAsState()
    val busy by c.busy.collectAsState()
    val msg by c.message.collectAsState()
    var picked by remember { mutableStateOf<WifiNetwork?>(null) }
    var other by remember { mutableStateOf(false) }
    var showList by remember { mutableStateOf(change) }
    var scanned by remember { mutableStateOf(false) }
    LaunchedEffect(board) { c.ensureLink() }
    // Never an endless spinner: after 20 s without a link, say so and offer Retry.
    var slow by remember { mutableStateOf(false) }
    var slowKey by remember { mutableIntStateOf(0) }
    LaunchedEffect(link, slowKey) { slow = false; if (link != LinkState.READY) { delay(20_000); slow = true } }
    LaunchedEffect(link, status?.wifi) {
        // One automatic scan per visit, only when the board isn't on Wi-Fi already (or the user is changing it).
        if (!scanned && link == LinkState.READY && (change || status?.wifi != WifiState.CONNECTED)) { scanned = true; c.scanWifi() }
    }
    val name = c.store.boardName ?: "the board"
    val wrap: @Composable (@Composable ColumnScope.() -> Unit) -> Unit = { body ->
        if (change) Card { Column(verticalArrangement = Arrangement.spacedBy(Console.Space.s12), content = body) }
        else Column(verticalArrangement = Arrangement.spacedBy(Console.Space.s12), content = body)
    }
    wrap {
        if (link != LinkState.READY) {
            when {
                link == LinkState.FAILED -> { ErrorText(linkError ?: "Can't reach $name"); SecondaryButton("Retry", onClick = { c.retryLink() }) }
                slow -> {
                    Lamp(LampState.WARN, "Still connecting", name)
                    Text((linkError?.let { "$it. " } ?: "") + "Make sure the board is powered and nearby. If it keeps failing, unplug it for a few seconds.",
                        style = ConsoleType.small, color = Console.ink2)
                    SecondaryButton("Retry", onClick = { slowKey++; c.retryLink() })
                }
                else -> Lamp(LampState.WORKING, "Connecting to board", linkError?.let { "retrying: $it" } ?: "over Bluetooth")
            }
            return@wrap
        }
        val s = status
        when (s?.wifi) {
            WifiState.CONNECTED -> if (change) Lamp(LampState.OK, "Connected", listOfNotNull(s.ssid, s.ip).joinToString(" · "))
            WifiState.CONNECTING -> { Lamp(LampState.WORKING, "Joining", s.ssid ?: "network"); return@wrap }
            WifiState.FAILED -> ErrorText(WifiList.explain(s.err))
            else -> Unit
        }
        ErrorText(msg)
        val list = networks
        if (list == null) { Lamp(LampState.WORKING, "Looking for networks", "the board scans 2.4 GHz"); return@wrap }
        // In the checklist: the phone's own network (or the strongest), password only.
        val pre = if (change) null else WifiList.preselect(list, remember { c.phoneSsid() })
        val joining = picked ?: if (!showList && !other) pre else null
        if (joining != null || other) {
            JoinForm(joining, onCancel = if (pre != null && picked == null && !other) null else ({ picked = null; other = false })) { ssid, pw ->
                picked = null; other = false; showList = change
                c.joinWifi(ssid, pw)
            }
            if (picked == null && !other) LinkButton("Choose another network", onClick = { showList = true; picked = null })
            return@wrap
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Legend("Networks the board can see", modifier = Modifier.weight(1f))
            IconButton(onClick = { c.scanWifi() }, enabled = busy == null) { Icon(Icons.Filled.Refresh, "Scan again", tint = Console.ink2) }
        }
        Column(Modifier.fillMaxWidth().background(Console.surface2, Console.shapeMd)) {
            if (list.isEmpty()) Text("No networks found. Scan again.", style = ConsoleType.small, color = Console.ink2, modifier = Modifier.padding(Console.Space.s12))
            WifiList.tidy(list).forEachIndexed { i, n ->
                if (i > 0) LineDivider()
                Row(Modifier.fillMaxWidth().heightIn(min = Console.touchTarget).clickable { picked = n }.padding(horizontal = Console.Space.s12, vertical = Console.Space.s12),
                    verticalAlignment = Alignment.CenterVertically) {
                    SignalBars(WifiList.bars(n.rssi))
                    Spacer(Modifier.width(Console.Space.s12))
                    Text(n.ssid, style = ConsoleType.body, color = Console.ink, modifier = Modifier.weight(1f))
                    if (n.secure) Icon(Icons.Filled.Lock, "Secured", Modifier.size(16.dp), tint = Console.ink2)
                }
            }
            LineDivider()
            Text("Other network…", style = ConsoleType.body, color = Console.accent,
                modifier = Modifier.fillMaxWidth().clickable { other = true }.padding(Console.Space.s12))
        }
    }
}

/**
 * Network name (for "Other network") and password, inline rather than in a dialog: on the iQOO, Gboard attached to a
 * dead fallback connection inside a Compose dialog window and typed characters never arrived.
 */
@Composable
private fun JoinForm(net: WifiNetwork?, onCancel: (() -> Unit)?, onJoin: (String, String) -> Unit) {
    var ssid by rememberSaveable(net?.ssid) { mutableStateOf(net?.ssid ?: "") }
    var pw by remember(net?.ssid) { mutableStateOf("") }
    var show by remember { mutableStateOf(false) }
    val other = net == null
    val needsPw = net?.secure ?: true
    val ok = WifiList.canJoin(ssid, pw, secure = needsPw, other = other)
    // No autofocus: a programmatic keyboard request while the panel animates in left Gboard stuck invisible on the
    // iQOO (ImeTracker: shown, then every request cancelled at PHASE_CLIENT_APPLY_ANIMATION). The user taps the field.
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val view = LocalView.current
    val ctx = LocalContext.current
    if (net != null) Lamp(LampState.WORKING, "Network", net.ssid)
    if (other) OutlinedTextField(ssid, { ssid = it }, label = { Text("Network name") }, singleLine = true, shape = Console.shapeSm,
        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Next),
        modifier = Modifier.fillMaxWidth().focusRequester(focus))
    if (needsPw) OutlinedTextField(pw, { pw = it }, shape = Console.shapeSm,
        label = { Text(if (other) "Password (empty for an open network)" else "Wi-Fi password") }, singleLine = true,
        visualTransformation = if (show) VisualTransformation.None else PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = if (show) KeyboardType.Text else KeyboardType.Password, autoCorrectEnabled = false, imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { if (ok) onJoin(ssid.trim(), pw) }),
        trailingIcon = { LinkButton(if (show) "Hide" else "Show", onClick = { show = !show }) },
        modifier = Modifier.fillMaxWidth().then(if (other) Modifier else Modifier.focusRequester(focus)))
    PrimaryButton("Join", onClick = { onJoin(ssid.trim(), pw) }, enabled = ok)
    if (onCancel != null) SecondaryButton("Cancel", onClick = onCancel)
    Text("The password goes to the board over the encrypted Bluetooth link. PhoneBridge doesn't keep it.", style = ConsoleType.small, color = Console.ink2)
    // The paired board is a Bluetooth keyboard, so Gboard may show only its slim bar instead of the keys.
    Text("Keyboard not showing? The board counts as a hardware keyboard, so your phone may show only a slim bar. Tap the keyboard icon on that bar, or:",
        style = ConsoleType.small, color = Console.ink2)
    Row(horizontalArrangement = Arrangement.spacedBy(Console.Space.s8)) {
        SecondaryButton("Show keyboard", compact = true, onClick = {
            runCatching { focus.requestFocus() }
            keyboard?.show()
            if (android.os.Build.VERSION.SDK_INT >= 30) view.windowInsetsController?.show(android.view.WindowInsets.Type.ime())
        })
        SecondaryButton("Choose keyboard", compact = true, onClick = {
            ctx.getSystemService(android.view.inputmethod.InputMethodManager::class.java)?.showInputMethodPicker()
        })
    }
}

// ---- Cloud ----

@Composable
private fun CloudPanel(c: SetupController, single: Boolean) {
    val facts by c.facts.collectAsState()
    val p by c.cloud.collectAsState()
    if (single) LaunchedEffect(Unit) { c.ensureLink() }
    val stages = listOf(
        CloudProgress.Stage.TOKEN to "Key for the board",
        CloudProgress.Stage.SENDING to "Sent to the board",
        CloudProgress.Stage.BOARD_CONNECTING to "Board connects",
        CloudProgress.Stage.CONFIRMING to "Server sees it",
    )
    val allDone = p.stage == CloudProgress.Stage.DONE || (p.stage == CloudProgress.Stage.IDLE && facts.cloudOnline)
    Column(verticalArrangement = Arrangement.spacedBy(Console.Space.s4)) {
        stages.forEach { (st, label) ->
            val lamp = when {
                allDone || p.stage > st -> LampState.OK
                p.stage == st && p.error != null -> LampState.DANGER
                p.stage == st -> LampState.WORKING
                else -> LampState.OFF
            }
            Lamp(lamp, label)
        }
    }
    if (p.error != null) { ErrorText(p.error); PrimaryButton("Try again", onClick = { c.connectCloud() }) }
    else if (single && !p.running) PrimaryButton(if (facts.cloudOnline) "Reconnect" else "Connect", onClick = { c.connectCloud() })
}

// ---- Screen sharing ----

@Composable
private fun SharingPanel(c: SetupController, host: Host) {
    // Ask once, the moment the row is reached: Android's consent dialog is the only tap.
    LaunchedEffect(Unit) { delay(400); if (c.claim(Step.SHARING)) host.startSharing() }
    Text("Android asks to share the screen: choose the entire screen. Frames go only to your server, only when it asks.",
        style = ConsoleType.small, color = Console.ink2)
    PrimaryButton("Start screen sharing", onClick = { host.startSharing() })
}

// ---- Test tap ----

private sealed interface TapUi {
    data object Idle : TapUi
    data object Sending : TapUi
    data object Waiting : TapUi
    data object Hit : TapUi
    data class Miss(val why: String) : TapUi
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun TestTapPanel(c: SetupController, host: Host) {
    val scope = rememberCoroutineScope()
    var ui by remember { mutableStateOf<TapUi>(TapUi.Idle) }
    var center by remember { mutableStateOf(Offset.Zero) }
    var radiusPx by remember { mutableFloatStateOf(0f) }
    val into = remember { BringIntoViewRequester() }

    fun run() = scope.launch {
        val (w, h) = host.realScreenSize()
        into.bringIntoView()
        delay(300) // let the scroll settle before reading the target's position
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
                (t.rawX / w).toDouble(), (t.rawY / h).toDouble(), w.toDouble() / h) -> TapUi.Hit
            else -> TapUi.Miss("It tapped at ${(100 * t.rawX / w).toInt()}%, ${(100 * t.rawY / h).toInt()}% of the screen, off the target.")
        }
        // Let the green target show for a moment before Ready takes over.
        if (ui == TapUi.Hit) { delay(900); c.testTapPassed() }
    }

    // Automatic: once the target is on screen, the board taps it through the cloud, like a task would.
    LaunchedEffect(Unit) { delay(800); if (c.claim(Step.TEST_TAP)) run() }

    Text(if (c.simulated) "Simulated board: tap the target yourself." else "The board taps the target through the cloud, just like a task would. Don't touch the screen.",
        style = ConsoleType.small, color = Console.ink2)
    Box(Modifier.fillMaxWidth().height(150.dp).bringIntoViewRequester(into), contentAlignment = Alignment.Center) {
        Target(ui, Modifier.size(112.dp).onGloballyPositioned {
            val p = it.positionOnScreen()
            center = Offset(p.x + it.size.width / 2f, p.y + it.size.height / 2f)
            radiusPx = it.size.width / 2f
        })
    }
    when (val u = ui) {
        TapUi.Idle -> PrimaryButton("Tap it", onClick = { run() })
        TapUi.Sending -> Lamp(LampState.WORKING, "Sending the tap")
        TapUi.Waiting -> Lamp(LampState.WORKING, "Watching for the tap")
        TapUi.Hit -> Lamp(LampState.OK, "Landed on the target")
        is TapUi.Miss -> { ErrorText(u.why); PrimaryButton("Try again", onClick = { run() }) }
    }
    if (ui is TapUi.Miss || ui == TapUi.Idle) LinkButton("Skip for now", onClick = { c.skipTestTap() })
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
    val hit = ui == TapUi.Hit
    Canvas(modifier) {
        val r = size.minDimension / 2
        val col = if (hit) Console.ok else Console.accent
        drawCircle(col.copy(alpha = 0.14f), r)
        drawCircle(col.copy(alpha = 0.55f), r * 0.68f, style = Stroke(r * 0.06f))
        drawCircle(col, r * 0.42f, style = Stroke(r * 0.07f))
        drawCircle(col, r * 0.18f)
    }
}

// ---- Ready ----

@Composable
private fun ReadyScreen(c: SetupController, host: Host) {
    val url = c.website()
    Hero(bottom = {
        PrimaryButton("Open website", onClick = { host.openUrl(url) })
        SecondaryButton("Phone status", onClick = { c.openStatus() })
    }) {
            VSpace(Console.Space.s48 + Console.Space.s32)
            AppIcon(88.dp)
            VSpace(Console.Space.s32)
            Lamp(LampState.OK, "All set", "board, Wi-Fi, cloud and screen sharing")
            VSpace(Console.Space.s8)
            Text("Ready — give it tasks on the website", style = ConsoleType.display, color = Console.ink)
            VSpace(Console.Space.s16)
            Text(url.removePrefix("https://"), style = ConsoleType.mono, color = Console.accent)
            VSpace(Console.Space.s16)
            Text("Open it on your laptop or another phone, type what this phone should do, and watch it happen. Keep screen sharing on while tasks run.",
                style = ConsoleType.body, color = Console.ink2)
    }
}

// ---- Debug ----

@Composable
fun SimulateSwitch(c: SetupController) {
    var on by remember { mutableStateOf(c.simulated) }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Legend("Debug")
            Text("Simulate board and server", style = ConsoleType.bodyStrong, color = Console.ink)
            Text("Walk through setup without the new firmware.", style = ConsoleType.small, color = Console.ink2)
        }
        Switch(checked = on, onCheckedChange = { on = it; c.setSimulated(it) },
            colors = SwitchDefaults.colors(checkedTrackColor = Console.accent, checkedThumbColor = Console.onAccent))
    }
}
