package pb.app.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import pb.app.setup.PhoneController
import pb.core.setup.AttachFlow
import pb.core.setup.SetupStep
import pb.core.setup.StepState
import pb.core.setup.StepWords
import pb.core.setup.WifiList
import pb.core.setup.WifiNetwork

/**
 * Attach Clicker (decisions §4.2): one list of steps that tick themselves. The person's only taps are Android's Pair
 * prompt and, for a brand-new Clicker, the Wi-Fi password (the phone's own network is preselected). The Wi-Fi form is
 * inline, never in a dialog window: on the iQOO, Gboard attached to a dead connection inside a Compose dialog and typed
 * characters never arrived. The test tap's target shows while the Clicker gets ready to tap.
 */
@Composable
fun AttachScreen(c: PhoneController, host: Host, modifier: Modifier) {
    val s by c.attach.state.collectAsState()
    val colors = Neo.colors
    val view = LocalView.current
    LaunchedEffect(s.finished) { if (s.finished) Haptics.confirm(view) }
    val finishing = s.mode == AttachFlow.Mode.BLUETOOTH_ONLY
    Box(modifier.windowInsetsPadding(WindowInsets.safeDrawing).imePadding(), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = Neo.columnMax).fillMaxSize()) {
            Row(Modifier.fillMaxWidth().height(Neo.Size.topBar).padding(horizontal = Neo.Space.s4), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = { c.leaveAttach() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back", tint = colors.ink) }
                Spacer(Modifier.width(Neo.Space.s4))
                Text(if (finishing) "Finish attaching" else "Attach Phonepilot Keyboard", style = NeoType.title, color = colors.ink)
            }
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = Neo.Space.s16, vertical = Neo.Space.s16),
                verticalArrangement = Arrangement.spacedBy(Neo.Space.s20)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    ClickerGlyph(if (s.finished) GlyphState.ATTACHED else GlyphState.BASE, size = Neo.Size.glyphHero)
                    Spacer(Modifier.width(Neo.Space.s16))
                    Column(Modifier.weight(1f)) {
                        Text(s.clickerName ?: "Your Phonepilot Keyboard", style = NeoType.heading, color = colors.ink)
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            StatusDot(when {
                                s.finished -> DotState.READY
                                s.failure != null -> DotState.ERROR
                                s.wifi != null -> DotState.NEEDS_YOU
                                s.current == SetupStep.CLICKER_WIFI || s.current == SetupStep.CLICKER_ONLINE -> DotState.CONNECTING
                                else -> DotState.ATTACHING
                            })
                            Spacer(Modifier.width(Neo.Space.s8))
                            Muted(when {
                                s.finished -> "Ready. The AI can tap and type on this phone."
                                s.failure != null -> "Stopped. See the step below."
                                s.wifi != null -> "Needs you"
                                else -> "Plug it in and keep it close to this phone"
                            })
                        }
                    }
                }
                StepList(s.rows.map { row -> attachRow(c, host, s, row) })
                if (s.finished) NeoButton("Done", onClick = { c.leaveAttach() })
            }
        }
    }
}

private fun stamp(state: StepState?) = when (state) {
    null -> StampState.PENDING
    StepState.ACTIVE -> StampState.CURRENT
    StepState.DONE -> StampState.DONE
    StepState.FAILED -> StampState.FAILED
    StepState.SKIPPED -> StampState.SKIPPED
}

private fun attachRow(c: PhoneController, host: Host, s: AttachFlow.State, row: AttachFlow.Row): StepRow {
    val failedHere = s.failure?.step == row.step
    val active = row.state == StepState.ACTIVE
    val asking = row.step == SetupStep.CLICKER_WIFI && s.wifi != null
    val state = if (asking) StampState.NEEDS_YOU else stamp(row.state)
    val detail = when {
        failedHere -> s.failure!!.detail
        row.state == StepState.FAILED && row.step == SetupStep.CLICKER_WIFI && asking -> null
        row.detail != null && row.state != StepState.ACTIVE -> row.detail
        !active && !asking -> null
        else -> when (row.step) {
            SetupStep.CLICKER_FOUND -> "Looking for a Phonepilot Keyboard nearby…"
            SetupStep.CLICKER_CONNECTED -> "Tap Pair when Android asks. Leave contacts and call history off: the Phonepilot Keyboard doesn't need them."
            SetupStep.CLICKER_WIFI -> s.joining?.let { "Joining $it…" } ?: "Choose the Wi-Fi network for the Phonepilot Keyboard"
            SetupStep.CLICKER_ONLINE -> "The Phonepilot Keyboard is connecting to Phonepilot…"
            SetupStep.TEST_TAP -> if (s.tapping) "Don't touch the screen. The Phonepilot Keyboard taps the target." else "Waiting for the Phonepilot Keyboard to connect to this phone…"
            else -> null
        }
    }
    val action: (@Composable ColumnScope.() -> Unit)? = when {
        failedHere -> { {
            val f = s.failure!!
            if (f.bluetoothOff) NeoButton("Turn on Bluetooth", onClick = { host.enableBluetooth() }, kind = ButtonKind.SECONDARY, large = true)
            NeoButton("Try again", onClick = { c.attach.retry() })
            if (f.step == SetupStep.CLICKER_WIFI || f.step == SetupStep.CLICKER_ONLINE) OnComputer()
        } }
        asking -> { { WifiForm(c, s.wifi!!) } }
        row.step == SetupStep.TEST_TAP && active -> { { TapSpot() } }
        else -> null
    }
    return StepRow(row.step.name, StepWords.title(row.step), state, detail, action)
}

// ---- Wi-Fi ----

/** The phone's network preselected, password only; the list and "Other network" as the fallback. */
@Composable
private fun WifiForm(c: PhoneController, ask: AttachFlow.WifiAsk) {
    var picked by remember(ask) { mutableStateOf(ask.preselected) }
    var list by remember(ask) { mutableStateOf(ask.preselected == null) }
    var other by remember(ask) { mutableStateOf(false) }
    Banner(ask.error)
    when {
        other -> JoinFields(null, onJoin = c.attach::joinWifi, onBack = { other = false; list = true })
        !list && picked != null -> {
            JoinFields(picked, onJoin = c.attach::joinWifi, onBack = null)
            GhostButton("Choose another network", onClick = { list = true })
        }
        else -> NetworkList(ask.networks, onPick = { picked = it; list = false }, onOther = { other = true }, onRescan = { c.attach.rescanWifi() })
    }
    OnComputer()
}

/** The other side exists: the Clicker can be set up over USB on the computer too. */
@Composable
private fun OnComputer() = Muted(stringResource(pb.app.R.string.attach_on_computer), style = NeoType.caption)

@Composable
private fun NetworkList(nets: List<WifiNetwork>, onPick: (WifiNetwork) -> Unit, onOther: () -> Unit, onRescan: () -> Unit) {
    val colors = Neo.colors
    Column(Modifier.fillMaxWidth().background(colors.surface, Neo.shapeSm).border(Neo.Border.default, colors.border, Neo.shapeSm)) {
        if (nets.isEmpty()) Muted("The Phonepilot Keyboard didn't find any networks. Scan again.", Modifier.padding(Neo.Space.s12))
        nets.forEachIndexed { i, n ->
            if (i > 0) Rule()
            Row(Modifier.fillMaxWidth().heightIn(min = Neo.Size.touchTarget).clickable { onPick(n) }.padding(horizontal = Neo.Space.s12, vertical = Neo.Space.s12)
                .semantics(mergeDescendants = true) { contentDescription = "${n.ssid}, signal ${WifiList.bars(n.rssi)} of 4${if (n.secure) ", secured" else ""}" },
                verticalAlignment = Alignment.CenterVertically) {
                SignalBars(WifiList.bars(n.rssi))
                Spacer(Modifier.width(Neo.Space.s12))
                Text(n.ssid, style = NeoType.body, color = colors.ink, modifier = Modifier.weight(1f))
                if (n.secure) Icon(Icons.Filled.Lock, null, Modifier.size(16.dp), tint = colors.inkMuted)
            }
        }
        Rule()
        Text("Other network…", style = NeoType.bodyStrong, color = colors.accentText,
            modifier = Modifier.fillMaxWidth().heightIn(min = Neo.Size.touchTarget).clickable { onOther() }.padding(Neo.Space.s12))
    }
    GhostButton("Scan again", onClick = onRescan)
}

/** Network name (for "Other network") and password. No autofocus: a keyboard request mid-animation got stuck on the iQOO. */
@Composable
private fun JoinFields(net: WifiNetwork?, onJoin: (String, String) -> Unit, onBack: (() -> Unit)?) {
    val colors = Neo.colors
    var ssid by rememberSaveable(net?.ssid) { mutableStateOf(net?.ssid ?: "") }
    var pw by remember(net?.ssid) { mutableStateOf("") }
    var show by remember { mutableStateOf(false) }
    val typed = net == null
    val secure = net?.secure ?: true
    val ok = WifiList.canJoin(ssid, pw, secure = secure, other = typed)
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val view = LocalView.current
    val ctx = LocalContext.current
    if (net != null) Row(verticalAlignment = Alignment.CenterVertically) {
        SignalBars(WifiList.bars(net.rssi))
        Spacer(Modifier.width(Neo.Space.s12))
        Text(net.ssid, style = NeoType.heading, color = colors.ink)
    }
    if (typed) OutlinedTextField(ssid, { ssid = it }, label = { Text("Network name") }, singleLine = true, shape = Neo.shapeSm, colors = neoFieldColors(),
        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Next), modifier = Modifier.fillMaxWidth().focusRequester(focus))
    if (secure) OutlinedTextField(pw, { pw = it }, shape = Neo.shapeSm, colors = neoFieldColors(),
        label = { Text(if (typed) "Password (empty for an open network)" else "Wi-Fi password") }, singleLine = true,
        visualTransformation = if (show) VisualTransformation.None else PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = if (show) KeyboardType.Text else KeyboardType.Password, autoCorrectEnabled = false, imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { if (ok) onJoin(ssid.trim(), pw) }),
        trailingIcon = { GhostButton(if (show) "Hide" else "Show", onClick = { show = !show }) },
        modifier = Modifier.fillMaxWidth().then(if (typed) Modifier else Modifier.focusRequester(focus)))
    NeoButton("Join", onClick = { onJoin(ssid.trim(), pw) }, enabled = ok)
    if (onBack != null) GhostButton("Back to the list", onClick = onBack)
    Muted("The password goes to the Phonepilot Keyboard over the encrypted Bluetooth link. Phonepilot doesn't keep it.", style = NeoType.caption)
    // The bonded Clicker is a Bluetooth keyboard, so the phone may show only a slim bar instead of the keys.
    Muted("On-screen keyboard not showing? The Phonepilot Keyboard counts as a physical keyboard, so your phone may show only a slim bar. Tap its keyboard icon, or:", style = NeoType.caption)
    Row(horizontalArrangement = Arrangement.spacedBy(Neo.Space.s8)) {
        NeoButton("Show keyboard", kind = ButtonKind.SECONDARY, large = false, onClick = {
            runCatching { focus.requestFocus() }
            keyboard?.show()
            if (android.os.Build.VERSION.SDK_INT >= 30) view.windowInsetsController?.show(android.view.WindowInsets.Type.ime())
        })
        NeoButton("Choose keyboard", kind = ButtonKind.SECONDARY, large = false, onClick = {
            ctx.getSystemService(android.view.inputmethod.InputMethodManager::class.java)?.showInputMethodPicker()
        })
    }
}

// ---- the test tap target ----

/**
 * The tap marker (design/system.md "Tap marker"), big: a cyan ring with ink outlines and a centre dot, on the screen
 * backdrop. Registers its place for [TapTarget] while it is shown.
 */
@Composable
private fun TapSpot() {
    val colors = Neo.colors
    val ctx = LocalContext.current
    DisposableEffect(Unit) { onDispose { TapTarget.place(null) } }
    Box(Modifier.fillMaxWidth().height(140.dp).background(colors.screenBackdrop, Neo.shapeMd).border(Neo.Border.strong, colors.border, Neo.shapeMd),
        contentAlignment = Alignment.Center) {
        Canvas(Modifier.size(88.dp).clearAndSetSemantics { contentDescription = "Test tap target" }.onGloballyPositioned {
            val p = it.positionOnScreen()
            val (w, h) = realScreenSize(ctx)
            TapTarget.place(TapTarget.Spot(p.x + it.size.width / 2f, p.y + it.size.height / 2f, it.size.width / 2f, w, h))
        }) {
            val r = size.minDimension / 2
            val ring = 6.dp.toPx()
            val edge = 1.5.dp.toPx()
            drawCircle(colors.tapMarkerRing, r - ring / 2 - edge, style = Stroke(ring + 2 * edge))
            drawCircle(colors.tapMarker, r - ring / 2 - edge, style = Stroke(ring))
            drawCircle(colors.tapMarkerRing, 9.dp.toPx())
            drawCircle(colors.tapMarker, 9.dp.toPx() - edge, Offset(size.width / 2, size.height / 2))
        }
    }
}
