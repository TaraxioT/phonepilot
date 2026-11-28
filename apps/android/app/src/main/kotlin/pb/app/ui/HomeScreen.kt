package pb.app.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LargeTopAppBar
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberTopAppBarState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import pb.app.BuildConfig
import pb.app.PhoneState
import pb.app.setup.PhoneController
import pb.app.setup.Permissions
import pb.core.setup.AiActivity
import pb.core.setup.AwayReady
import pb.core.setup.ClickerCard
import pb.core.setup.PhoneSetup

/**
 * Home after setup (design/system.md "Home"): This phone, Clicker, What the AI is doing now, and Details (collapsed).
 * Compact: one column. Large (≥ 600 dp): This phone and Clicker on the left, the AI and Details on the right. The
 * Clicker reloads every 5 s and the AI every 2 s while this screen is shown and PhoneBridge is in the foreground
 * (started); polling stops while other apps are on screen.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(c: PhoneController, host: Host, modifier: Modifier) {
    val colors = Neo.colors
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(lifecycle) { lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { c.watchHome() } }
    val bar = TopAppBarDefaults.exitUntilCollapsedScrollBehavior(rememberTopAppBarState())
    Scaffold(
        modifier.nestedScroll(bar.nestedScrollConnection),
        containerColor = colors.canvas,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            LargeTopAppBar(
                title = { Text("Phonepilot", maxLines = 1) },
                scrollBehavior = bar,
                colors = TopAppBarDefaults.topAppBarColors(containerColor = colors.canvas, scrolledContainerColor = colors.canvas,
                    titleContentColor = colors.ink),
            )
        },
    ) { pad ->
        BoxWithConstraints(Modifier.padding(pad)) {
            val large = maxWidth >= Neo.largeMin
            val gutter = if (large) Neo.Space.s24 else Neo.Space.s16
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(PaddingValues(horizontal = gutter, vertical = Neo.Space.s8))
                .padding(bottom = Neo.Space.s24), verticalArrangement = Arrangement.spacedBy(Neo.Space.s16)) {
                val notice by c.notice.collectAsState()
                if (notice != null) Banner(notice, error = false, modifier = Modifier.clickable { c.notice.value = null })
                if (large) {
                    Row(horizontalArrangement = Arrangement.spacedBy(gutter)) {
                        Column(Modifier.weight(1f).widthIn(max = Neo.columnMax), verticalArrangement = Arrangement.spacedBy(Neo.Space.s16)) {
                            ThisPhoneCard(c, host); ClickerCardView(c); AwayCard()
                        }
                        Column(Modifier.weight(1f).widthIn(max = Neo.columnMax), verticalArrangement = Arrangement.spacedBy(Neo.Space.s16)) {
                            AiCard(c); Details(c, host)
                        }
                    }
                } else {
                    ThisPhoneCard(c, host); ClickerCardView(c); AwayCard(); AiCard(c); Details(c, host)
                }
            }
        }
    }
}

// ---- This phone ----

@Composable
private fun ThisPhoneCard(c: PhoneController, host: Host) {
    val f by c.facts.collectAsState()
    val phone by PhoneState.flow.collectAsState()
    val colors = Neo.colors
    val current = PhoneSetup.current(f)
    Card(label = "This phone", trailing = {
        val (dot, words) = when (phone.hub) {
            PhoneState.Hub.CONNECTED -> DotState.READY to "Online"
            PhoneState.Hub.CONNECTING -> DotState.CONNECTING to "Connecting"
            else -> DotState.OFFLINE to "Offline"
        }
        StatusDot(dot)
        Spacer(Modifier.width(Neo.Space.s8))
        Text(words, style = NeoType.caption, color = colors.inkMuted)
    }) {
        Column(verticalArrangement = Arrangement.spacedBy(Neo.Space.s12)) {
            PhoneSetup.steps.forEach { s ->
                val row = phoneStepRow(c, host, f, s, current)
                Row(verticalAlignment = Alignment.Top, modifier = Modifier.semantics(mergeDescendants = row.action == null) {}) {
                    Stamp(row.state, Modifier.padding(top = 1.dp))
                    Spacer(Modifier.width(Neo.Space.s12))
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(Neo.Space.s8)) {
                        Text(row.title, style = NeoType.bodyStrong, color = colors.ink)
                        row.detail?.let { Muted(it) }
                        row.action?.invoke(this)
                    }
                }
            }
        }
    }
}

// ---- Clicker ----

@Composable
private fun ClickerCardView(c: PhoneController) {
    val status by c.status.collectAsState()
    val err by c.statusError.collectAsState()
    val use by c.use.collectAsState()
    val colors = Neo.colors
    val view = LocalView.current
    val card = ClickerCard.of(status)
    var wasConnected by remember { mutableStateOf<Boolean?>(null) }
    LaunchedEffect(card) {
        val now = card is ClickerCard.Connected
        if (wasConnected == false && now) Haptics.confirm(view)
        wasConnected = now
    }
    Card(label = "Phonepilot Keyboard") {
        val (glyph, name, line, dot) = when (card) {
            ClickerCard.Loading -> Quad(GlyphState.BASE, "Phonepilot Keyboard", if (err != null) "Can't check the Phonepilot Keyboard right now" else "Checking…", null)
            ClickerCard.None -> Quad(GlyphState.NONE, "No Phonepilot Keyboard", "Attach a Phonepilot Keyboard so the AI can tap and type on this phone.", null)
            is ClickerCard.Finish -> Quad(GlyphState.BASE, card.name, "Finish attaching the Phonepilot Keyboard", DotState.ATTACHING)
            is ClickerCard.Elsewhere -> Quad(GlyphState.ELSEWHERE, card.name, "Phonepilot Keyboard on ${card.phoneName}", null)
            is ClickerCard.Connected -> Quad(GlyphState.ATTACHED, card.name, "Attached · connected", DotState.READY)
            is ClickerCard.Offline -> Quad(GlyphState.ATTACHED, card.name, "The Phonepilot Keyboard is offline. Check that it is plugged in and on Wi-Fi, then try again.", DotState.ERROR)
            is ClickerCard.NotConnected -> Quad(GlyphState.ATTACHED, card.name, "Attached · not connected. Keep it close to this phone.", DotState.CONNECTING)
        }
        val switching = use.running
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.semantics(mergeDescendants = true) {
            stateDescription = if (switching) "Switching to this phone" else line
        }) {
            ClickerGlyph(glyph, tint = if (glyph == GlyphState.NONE) colors.inkSubtle else colors.ink)
            Spacer(Modifier.width(Neo.Space.s12))
            Column(Modifier.weight(1f)) {
                Text(name, style = NeoType.heading, color = colors.ink)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    val d = if (switching) DotState.SWITCHING else dot
                    if (d != null) { StatusDot(d); Spacer(Modifier.width(Neo.Space.s8)) }
                    Muted(if (switching) "Switching to this phone…" else line)
                }
            }
        }
        (card as? ClickerCard.Elsewhere)?.update?.let { VSpace(Neo.Space.s8); Muted(it, style = NeoType.caption) }
        use.text?.let { VSpace(Neo.Space.s12); Banner(it, error = use.failed) }
        val action: Pair<String, () -> Unit>? = when (card) {
            ClickerCard.None -> "Attach Phonepilot Keyboard" to { c.startAttach() }
            is ClickerCard.Finish -> "Finish" to { c.startAttach(bluetoothOnly = true) }
            is ClickerCard.Elsewhere -> "Use it here" to { c.useHere() }
            is ClickerCard.NotConnected -> "Reconnect" to { c.startAttach(bluetoothOnly = true) }
            else -> null
        }
        if (action != null) {
            VSpace(Neo.Space.s16)
            NeoButton(action.first, onClick = action.second, busy = switching && card is ClickerCard.Elsewhere,
                icon = if (card == ClickerCard.None) pb.app.R.drawable.ic_clicker else null)
        }
    }
}

private data class Quad(val glyph: GlyphState, val name: String, val line: String, val dot: DotState?)

// ---- Leave it at home ----

/** Whether this phone can be left at home and used from the computer: waking the screen, coming back after a restart. */
@Composable
private fun AwayCard() {
    val phone by PhoneState.flow.collectAsState()
    val ctx = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    // Battery use can change in Settings while PhoneBridge is in the background: read it again on every return.
    var battery by remember { mutableStateOf(Permissions.batteryUnrestricted(ctx)) }
    LaunchedEffect(lifecycle) { lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { battery = Permissions.batteryUnrestricted(ctx) } }
    val f = AwayReady.Facts(screen = phone.a11y, batteryUnrestricted = battery)
    val colors = Neo.colors
    Card(label = AwayReady.TITLE) {
        Column(verticalArrangement = Arrangement.spacedBy(Neo.Space.s12)) {
            Text(AwayReady.headline(f), style = NeoType.bodyStrong, color = colors.ink)
            AwayReady.rows(f).forEach { row ->
                Row(verticalAlignment = Alignment.Top, modifier = Modifier.semantics(mergeDescendants = true) {}) {
                    Stamp(if (row.ok) StampState.DONE else StampState.NEEDS_YOU, Modifier.padding(top = 1.dp))
                    Spacer(Modifier.width(Neo.Space.s12))
                    Column(Modifier.weight(1f)) {
                        Text(row.title, style = NeoType.body, color = colors.ink)
                        Muted(row.detail)
                    }
                }
            }
            Muted(AwayReady.CHARGER)
        }
    }
}

// ---- What the AI is doing now ----

@Composable
private fun AiCard(c: PhoneController) {
    val a by c.activity.collectAsState()
    val colors = Neo.colors
    val view = LocalView.current
    var lastKind by remember { mutableStateOf(a.kind) }
    LaunchedEffect(a.kind) {
        if (a.kind != lastKind) {
            if (a.kind == AiActivity.Kind.DONE) Haptics.confirm(view)
            if (a.kind == AiActivity.Kind.FAILED) Haptics.reject(view)
            lastKind = a.kind
        }
    }
    Card(label = "The AI") {
        Column(Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }, verticalArrangement = Arrangement.spacedBy(Neo.Space.s8)) {
            when (a.kind) {
                AiActivity.Kind.IDLE -> Muted(a.line, style = NeoType.body)
                else -> {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        StatusDot(when (a.kind) {
                            AiActivity.Kind.WORKING -> DotState.WORKING
                            AiActivity.Kind.NEEDS_YOU -> DotState.NEEDS_YOU
                            AiActivity.Kind.DONE -> DotState.READY
                            AiActivity.Kind.FAILED -> DotState.ERROR
                            else -> DotState.OFFLINE
                        })
                        Spacer(Modifier.width(Neo.Space.s8))
                        Text(when (a.kind) {
                            AiActivity.Kind.WORKING -> "AI is working…"
                            AiActivity.Kind.NEEDS_YOU -> "Needs you"
                            AiActivity.Kind.DONE -> "Done"
                            AiActivity.Kind.FAILED -> "Stopped"
                            else -> "Stopped"
                        }, style = NeoType.smallStrong, color = when (a.kind) {
                            AiActivity.Kind.WORKING -> colors.workingText
                            AiActivity.Kind.NEEDS_YOU -> colors.warningText
                            AiActivity.Kind.DONE -> colors.successText
                            AiActivity.Kind.FAILED -> colors.dangerText
                            else -> colors.inkMuted
                        })
                    }
                    a.task?.let { Text(it, style = NeoType.bodyStrong, color = colors.ink, maxLines = 2, overflow = TextOverflow.Ellipsis) }
                    Row(verticalAlignment = Alignment.Top) {
                        Stamp(when (a.kind) {
                            AiActivity.Kind.DONE -> StampState.DONE
                            AiActivity.Kind.FAILED -> StampState.FAILED
                            AiActivity.Kind.NEEDS_YOU -> StampState.NEEDS_YOU
                            AiActivity.Kind.STOPPED -> StampState.SKIPPED
                            else -> StampState.CURRENT
                        }, Modifier.padding(top = 1.dp))
                        Spacer(Modifier.width(Neo.Space.s8))
                        Text(a.line, style = NeoType.small, color = colors.inkMuted, maxLines = 3, overflow = TextOverflow.Ellipsis)
                    }
                    a.clock?.let { Text(it, style = NeoType.mono, color = colors.inkSubtle) }
                }
            }
        }
    }
}

// ---- Details ----

@Composable
private fun Details(c: PhoneController, host: Host) {
    var open by rememberSaveable { mutableStateOf(false) }
    var confirm by remember { mutableStateOf<Confirm?>(null) }
    val status by c.status.collectAsState()
    val busy by c.busy.collectAsState()
    val link by c.link.collectAsState()
    val colors = Neo.colors
    val still = reducedMotion()
    Column {
        Row(Modifier.fillMaxWidth().heightIn(min = Neo.Size.touchTarget).clickable(role = Role.Button, onClickLabel = if (open) "Hide details" else "Show details") { open = !open }
            .semantics { stateDescription = if (open) "Shown" else "Hidden" }, verticalAlignment = Alignment.CenterVertically) {
            Text(if (open) "▾" else "▸", style = NeoType.bodyStrong, color = colors.accentText)
            Spacer(Modifier.width(Neo.Space.s8))
            Text("Details", style = NeoType.bodyStrong, color = colors.accentText)
        }
        AnimatedVisibility(open, enter = if (still) fadeIn(tween(0)) else fadeIn(tween(Neo.Motion.base)) + expandVertically(tween(Neo.Motion.base, easing = EaseOut)),
            exit = if (still) fadeOut(tween(0)) else fadeOut(tween(Neo.Motion.fast)) + shrinkVertically(tween(Neo.Motion.fast, easing = EaseIn))) {
            Card(padded = false) {
                val r = status
                val clicker = r?.clicker
                if (clicker != null) {
                    Item("Phonepilot Keyboard", clicker.name)
                    Item("Phonepilot Keyboard version", clicker.fw ?: r.bridge.fw ?: "Not known yet")
                    ClickerCard.updateNote(r)?.let { Item("Update", it) }
                    Column(Modifier.padding(Neo.Space.s16)) {
                        NeoButton("Detach Phonepilot Keyboard", onClick = { confirm = Confirm.DETACH }, kind = ButtonKind.SECONDARY, large = true, busy = busy)
                    }
                    Rule()
                }
                Item("Phonepilot website", (link?.origin ?: c.website()).removePrefix("https://"))
                Item("Phonepilot app version", BuildConfig.VERSION_NAME)
                Column(Modifier.padding(Neo.Space.s16), verticalArrangement = Arrangement.spacedBy(Neo.Space.s12)) {
                    NeoButton("Open the Phonepilot website", onClick = { host.openUrl(c.website()) }, kind = ButtonKind.SECONDARY, large = true)
                    NeoButton("Unlink this phone", onClick = { confirm = Confirm.UNLINK }, kind = ButtonKind.DANGER, large = true)
                }
            }
        }
    }
    when (confirm) {
        Confirm.DETACH -> ConfirmDialog("Detach the Phonepilot Keyboard?",
            "The AI can't tap on this phone until you attach a Phonepilot Keyboard again. The Keyboard stays paired, so that's quick.",
            "Detach", onDismiss = { confirm = null }) { confirm = null; c.detach() }
        Confirm.UNLINK -> ConfirmDialog("Unlink this phone?",
            "The AI can't see or use this phone until you scan a new code from the computer.",
            "Unlink", onDismiss = { confirm = null }) { confirm = null; c.unlink() }
        null -> Unit
    }
}

private enum class Confirm { DETACH, UNLINK }

@Composable
private fun Item(title: String, value: String) {
    Column(Modifier.fillMaxWidth().padding(horizontal = Neo.Space.s16, vertical = Neo.Space.s12).semantics(mergeDescendants = true) {}) {
        Text(title, style = NeoType.caption, color = Neo.colors.inkMuted)
        Text(value, style = NeoType.body, color = Neo.colors.ink)
    }
}

/** A Neo dialog: surface, strong border, the destructive action as a danger button. */
@Composable
fun ConfirmDialog(title: String, text: String, ok: String, onDismiss: () -> Unit, onOk: () -> Unit) {
    val colors = Neo.colors
    AlertDialog(onDismissRequest = onDismiss, containerColor = colors.surface, titleContentColor = colors.ink, textContentColor = colors.inkMuted,
        shape = Neo.shapeMd, tonalElevation = 0.dp,
        modifier = Modifier.border(Neo.Border.strong, colors.border, Neo.shapeMd),
        title = { Text(title, style = NeoType.title) }, text = { Text(text, style = NeoType.body) },
        confirmButton = { NeoButton(ok, onClick = onOk, kind = ButtonKind.DANGER, large = false) },
        dismissButton = { NeoButton("Cancel", onClick = onDismiss, kind = ButtonKind.SECONDARY, large = false) })
}
