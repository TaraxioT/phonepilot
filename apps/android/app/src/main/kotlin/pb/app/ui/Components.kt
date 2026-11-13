package pb.app.ui

import android.provider.Settings
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextFieldColors
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import pb.app.R

// Board components (design/system.md "Phone app: Board"): same names on web and iOS where they exist.

/** Whether the user turned animations off (animator duration scale 0): then nothing blinks and the trace snaps. */
@Composable
fun animationsOff(): Boolean {
    val ctx = LocalContext.current
    return remember { Settings.Global.getFloat(ctx.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f }
}

// ---- the slab: ink border, hard shadow, physical press ----

/**
 * Everything raised off the board: a flat [fill], a 2.5 dp ink border and a hard ink shadow [shadow] down-right.
 * The shadow is a plain ink rounded rect drawn behind the element (zero blur; Compose's `shadow()` blurs). Pressing
 * slides the element onto its shadow, so the shadow disappears (100 ms). Disabled: no shadow, 45% ink border.
 */
@Composable
fun Slab(
    modifier: Modifier = Modifier,
    fill: Color,
    shadow: Dp,
    enabled: Boolean = true,
    onClick: (() -> Unit)? = null,
    role: Role = Role.Button,
    contentAlignment: Alignment = Alignment.TopStart,
    content: @Composable BoxScope.() -> Unit,
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val focused by interaction.collectIsFocusedAsState()
    val press by animateFloatAsState(if (pressed && enabled && onClick != null) 1f else 0f, tween(Board.pressMs), label = "press")
    val lift = if (enabled) shadow else 0.dp
    Box(
        modifier
            // Not moved by the press below: the element slides onto it.
            .drawBehind {
                val o = lift.toPx()
                val r = Board.radius.toPx()
                if (o > 0f) drawRoundRect(Board.ink, Offset(o, o), size, CornerRadius(r))
                if (focused) focusRing(r)
            }
            .graphicsLayer { val d = press * lift.toPx(); translationX = d; translationY = d }
            .clip(Board.shape)
            .background(fill)
            .border(Board.border, if (enabled) Board.ink else Board.ink.copy(alpha = 0.45f), Board.shape)
            .then(if (onClick != null) Modifier.clickable(interaction, indication = null, enabled = enabled, role = role, onClick = onClick) else Modifier),
        contentAlignment = contentAlignment,
        content = content,
    )
}

/** 3 dp focus outline, 2 dp outside the element. */
private fun DrawScope.focusRing(radiusPx: Float) {
    val w = Board.focusWidth.toPx()
    val out = Board.focusGap.toPx() + w / 2
    drawRoundRect(Board.focus, Offset(-out, -out), Size(size.width + 2 * out, size.height + 2 * out),
        CornerRadius(radiusPx + out), style = Stroke(w))
}

// ---- buttons ----

private val buttonText = BoardType.row
private val compactText = BoardType.row.copy(fontSize = 14.sp, lineHeight = 18.sp)

@Composable
private fun SlabButton(text: String, onClick: () -> Unit, modifier: Modifier, enabled: Boolean, fill: Color, textColor: Color, compact: Boolean) {
    val m = if (compact) modifier.heightIn(min = Board.touchTarget) else modifier.fillMaxWidth().height(Board.buttonHeight)
    Slab(m, fill = if (enabled) fill else Board.off, shadow = Board.shadowControl, enabled = enabled, onClick = onClick,
        contentAlignment = Alignment.Center) {
        Text(text.uppercase(), style = if (compact) compactText else buttonText, color = if (enabled) textColor else Board.ink,
            modifier = Modifier.padding(horizontal = if (compact) 14.dp else Board.Space.s16))
    }
}

/** Gold, onGold ink, height 52, full width. One per screen. */
@Composable
fun PrimaryButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) =
    SlabButton(text, onClick, modifier, enabled, Board.gold, Board.onGold, compact = false)

/** Silk with ink text. [compact] = a trailing one-tap fix inside a row (still a 48 dp target). */
@Composable
fun SecondaryButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, compact: Boolean = false) =
    SlabButton(text, onClick, modifier, enabled, Board.silk, Board.ink, compact)

/** Danger fill, ink text: confirming something destructive. */
@Composable
fun DangerButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, compact: Boolean = false) =
    SlabButton(text, onClick, modifier, true, Board.danger, Board.ink, compact)

/** An underlined text link (gold on the board, purple on silk). */
@Composable
fun LinkButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val color = Ink.link
    Box(modifier.heightIn(min = Board.touchTarget).clip(Board.shape).clickable(role = Role.Button, onClick = onClick)
        .padding(horizontal = Board.Space.s8), contentAlignment = Alignment.CenterStart) {
        Text(text, style = BoardType.smallStrong.copy(textDecoration = TextDecoration.Underline), color = color)
    }
}

// ---- type helpers ----

/** Silkscreen legend: display face, uppercase, wide tracking. */
@Composable
fun Legend(text: String, modifier: Modifier = Modifier, color: Color = Ink.fg2) =
    Text(text.uppercase(), style = BoardType.label, color = color, modifier = modifier)

/** A display-face heading, uppercase. */
@Composable
fun Heading(text: String, modifier: Modifier = Modifier, style: TextStyle = BoardType.title, color: Color = Ink.fg) =
    Text(text.uppercase(), style = style, color = color, modifier = modifier)

// ---- card ----

/** Silk on purple: ink border, 4/4 hard shadow, padding 16; optional legend above an optional title. Text inside is ink. */
@Composable
fun Card(modifier: Modifier = Modifier, legend: String? = null, title: String? = null, padded: Boolean = true, content: @Composable ColumnScope.() -> Unit) {
    // Leaves room for the shadow so a parent's clip never cuts it.
    Slab(modifier.fillMaxWidth().padding(end = Board.shadowCard, bottom = Board.shadowCard), fill = Board.silk, shadow = Board.shadowCard) {
        WithInks(OnSilk) {
            Column(Modifier.fillMaxWidth().padding(if (padded) Board.Space.s16 else 0.dp)) {
                if (legend != null || title != null) {
                    Column(Modifier.padding(if (padded) 0.dp else Board.Space.s16).padding(bottom = if (padded) Board.Space.s12 else 0.dp)) {
                        if (legend != null) Legend(legend)
                        if (title != null) { if (legend != null) Spacer(Modifier.height(Board.Space.s4)); Heading(title) }
                    }
                }
                content()
            }
        }
    }
}

/** A 2 dp ink rule between rows inside a card (no hairlines). */
@Composable
fun LineDivider(modifier: Modifier = Modifier) = Box(modifier.fillMaxWidth().height(2.dp).background(Board.ink))

// ---- pad lamp ----

/** ok/live/danger/off/working. WORKING blinks (stepped) unless animations are off. */
enum class LampState { OK, LIVE, DANGER, OFF, WORKING }

private fun LampState.words() = when (this) {
    LampState.OK -> "ok"
    LampState.LIVE -> "live"
    LampState.DANGER -> "problem"
    LampState.OFF -> "off"
    LampState.WORKING -> "working"
}

/**
 * The lamp: a square pad with a via hole. OK = solid gold (ENIG), LIVE = cyan, DANGER = red, OFF = an outline,
 * WORKING = cyan that blinks in 1.2 s steps (on, off), steady with animations off.
 */
@Composable
fun Pad(state: LampState, modifier: Modifier = Modifier, size: Dp = Board.padSize) {
    val blink = state == LampState.WORKING && !animationsOff()
    var lit by remember(state) { mutableStateOf(true) }
    if (blink) LaunchedEffect(Unit) { while (true) { delay(Board.blinkMs / 2L); lit = !lit } }
    val fill: Color? = when (state) {
        LampState.OK -> Board.gold
        LampState.LIVE -> Board.live
        LampState.DANGER -> Board.danger
        LampState.OFF -> null
        LampState.WORKING -> if (lit || !blink) Board.live else null
    }
    val edge = when {
        fill != null -> Board.ink
        state == LampState.WORKING -> Board.live
        else -> Board.off
    }
    Canvas(modifier.size(size)) {
        val b = Board.border.toPx()
        val r = 3.dp.toPx()
        if (fill != null) drawRoundRect(fill, cornerRadius = CornerRadius(r))
        drawRoundRect(edge, Offset(b / 2, b / 2), Size(this.size.width - b, this.size.height - b), CornerRadius(r - b / 2), style = Stroke(b))
        val via = Board.padVia.toPx() / 2
        if (fill != null) drawCircle(Board.ink, via) else drawCircle(edge, via, style = Stroke(1.5.dp.toPx()))
    }
}

/** Pad + LEGEND + optional value ("BOARD · online"). */
@Suppress("ModifierParameter") // value is positional at every call site
@Composable
fun Lamp(state: LampState, legend: String, value: String? = null, modifier: Modifier = Modifier) {
    Row(modifier.semantics(mergeDescendants = true) { contentDescription = "$legend: ${value ?: state.words()}" },
        verticalAlignment = Alignment.CenterVertically) {
        Pad(state, size = 16.dp)
        Spacer(Modifier.width(Board.Space.s8))
        Legend(legend, color = Ink.fg)
        if (value != null) {
            Text("  ·  ", style = BoardType.label, color = Ink.fg2)
            Text(value, style = BoardType.small, color = Ink.fg2)
        }
    }
}

/** Pad + label + value + an optional trailing one-tap fix. */
@Suppress("ModifierParameter") // value is positional at every call site
@Composable
fun StatusRow(state: LampState, label: String, value: String? = null, modifier: Modifier = Modifier, action: (@Composable RowScope.() -> Unit)? = null) {
    Row(modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = Board.Space.s12, vertical = Board.Space.s8)
        .semantics(mergeDescendants = action == null) {},
        verticalAlignment = Alignment.CenterVertically) {
        Pad(state)
        Spacer(Modifier.width(Board.Space.s12))
        Column(Modifier.weight(1f)) {
            Text(label, style = BoardType.strong, color = Ink.fg)
            if (value != null) Text(value, style = BoardType.small, color = Ink.fg2)
        }
        if (action != null) { Spacer(Modifier.width(Board.Space.s8)); action() }
    }
}

// ---- the trace checklist ----

/** One step of a [TraceChecklist]. [content] is the current step's one inline action; it only shows while [current]. */
data class ChecklistItem(
    val key: String,
    val label: String,
    val state: LampState,
    val value: String? = null,
    val current: Boolean = false,
    val content: (@Composable ColumnScope.() -> Unit)? = null,
)

private val gutter = 44.dp
private val rowTop = 12.dp
/** Pad top so its centre lines up with the row label's first line (BoardType.row is 20 sp tall). */
private val padTop = rowTop + 10.dp - Board.padSize / 2

/**
 * The signature: steps are pads on a vertical copper trace drawn on the board. Done pads are gold, the current pad
 * blinks cyan, later pads are outlines. Each segment fills gold, top to bottom, once the step above it is done
 * (animated over 450 ms; snaps with animations off). The current step opens its action in a silk card beside its pad.
 *
 * The trace is drawn behind the column from the pads' measured centres, so rows can be any height (inline forms).
 */
@Composable
fun TraceChecklist(items: List<ChecklistItem>, modifier: Modifier = Modifier) {
    val still = animationsOff()
    val density = LocalDensity.current
    val padCentre = with(density) { (padTop + Board.padSize / 2).toPx() }
    /** Each row's pad centre (px, in this column), by key. */
    val centres = remember { mutableStateMapOf<String, Float>() }
    val fills = items.mapIndexed { i, item ->
        key(item.key) {
            val target = if (i < items.lastIndex && item.state == LampState.OK) 1f else 0f
            animateFloatAsState(target, if (still) snap() else tween(Board.traceFillMs, easing = LinearEasing), label = "trace").value
        }
    }
    Column(modifier.fillMaxWidth().drawBehind {
        val x = gutter.toPx() / 2
        val w = Board.traceWidth.toPx()
        val edge = 1.5.dp.toPx()
        for (i in 0 until items.lastIndex) {
            val y0 = centres[items[i].key] ?: continue
            val y1 = centres[items[i + 1].key] ?: continue
            // Ink edge, then bare copper under the mask, then gold up to the fill level.
            drawRect(Board.ink, Offset(x - w / 2 - edge, y0), Size(w + 2 * edge, y1 - y0))
            drawRect(Board.off, Offset(x - w / 2, y0), Size(w, y1 - y0))
            val f = fills[i]
            if (f > 0f) drawRect(Board.gold, Offset(x - w / 2, y0), Size(w, (y1 - y0) * f))
        }
    }) {
        items.forEach { item ->
            key(item.key) {
                Row(Modifier.fillMaxWidth().onPlaced { centres[item.key] = it.positionInParent().y + padCentre }) {
                    Box(Modifier.width(gutter).padding(top = padTop), contentAlignment = Alignment.TopCenter) { Pad(item.state) }
                    Column(Modifier.weight(1f).padding(top = rowTop, bottom = Board.Space.s12)
                        .semantics(mergeDescendants = !item.current) {}) {
                        Text(item.label.uppercase(), style = BoardType.row,
                            color = if (item.state == LampState.OFF && !item.current) Ink.fg2 else Ink.fg)
                        if (item.value != null) Text(item.value, style = BoardType.small, color = Ink.fg2)
                        AnimatedVisibility(item.current && item.content != null,
                            enter = if (still) fadeIn(snap()) else fadeIn(tween(200)) + expandVertically(tween(200)),
                            exit = if (still) fadeOut(snap()) else fadeOut(tween(150)) + shrinkVertically(tween(150))) {
                            Card(Modifier.padding(top = Board.Space.s12)) {
                                Column(verticalArrangement = Arrangement.spacedBy(Board.Space.s12)) { item.content?.invoke(this) }
                            }
                        }
                    }
                }
            }
        }
    }
}

// ---- notes and errors ----

/** A quiet note: deep panel on the board, ink edge. */
@Composable
fun Note(text: String, modifier: Modifier = Modifier) =
    Text(text, style = BoardType.small, color = Board.onBoard2,
        modifier = modifier.fillMaxWidth().clip(Board.shape).background(Board.boardDeep).border(Board.border, Board.ink, Board.shape).padding(Board.Space.s12))

/** A one-line error: a flat danger block with ink text. Nothing when [text] is null. */
@Composable
fun ErrorText(text: String?, modifier: Modifier = Modifier) {
    if (text == null) return
    Row(modifier.fillMaxWidth().clip(Board.shape).background(Board.danger).border(Board.border, Board.ink, Board.shape)
        .padding(horizontal = Board.Space.s12, vertical = Board.Space.s8), verticalAlignment = Alignment.CenterVertically) {
        Text("!", style = BoardType.title, color = Board.ink)
        Spacer(Modifier.width(Board.Space.s12))
        Text(text, style = BoardType.smallStrong, color = Board.ink, modifier = Modifier.weight(1f))
    }
}

/** 0–4 Wi-Fi/Bluetooth signal bars. */
@Composable
fun SignalBars(bars: Int, modifier: Modifier = Modifier, color: Color = Ink.fg) {
    val dim = Board.off
    Canvas(modifier.size(width = 20.dp, height = 16.dp)) {
        val w = size.width / 4f
        for (i in 0 until 4) {
            val h = size.height * (i + 1) / 4f
            drawRect(if (i < bars) color else dim, Offset(i * w + w * 0.15f, size.height - h), Size(w * 0.7f, h))
        }
    }
}

// ---- brand ----

/** The adaptive icon's two layers (Compose can't draw an <adaptive-icon> directly), in an ink frame. */
@Composable
fun AppIcon(size: Dp, modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(Board.radius)
    Box(modifier.size(size).clip(shape).border(Board.border, Board.ink, shape)) {
        Image(painterResource(R.drawable.ic_launcher_background), null, Modifier.fillMaxSize())
        // The foreground is drawn for a 108-unit canvas of which 72 show; scale it up to fill.
        Image(painterResource(R.drawable.ic_launcher_foreground), null, Modifier.fillMaxSize().graphicsLayer { scaleX = 1.5f; scaleY = 1.5f })
    }
}

/** App icon, legend and title on the board, with an optional trailing control: the top of Status and Settings. */
@Composable
fun BrandHeader(modifier: Modifier = Modifier, legend: String = "PhoneBridge", title: String = "This phone", trailing: @Composable RowScope.() -> Unit = {}) {
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        AppIcon(40.dp)
        Spacer(Modifier.width(Board.Space.s12))
        Column(Modifier.weight(1f)) {
            Legend(legend)
            Heading(title)
        }
        trailing()
    }
}

@Composable
fun VSpace(h: Dp) = Spacer(Modifier.height(h))

/** Text fields sit in silk cards: ink text and edges, purple when focused. */
@Composable
fun boardFieldColors(): TextFieldColors = OutlinedTextFieldDefaults.colors(
    focusedTextColor = Board.ink, unfocusedTextColor = Board.ink, disabledTextColor = Board.ink2,
    focusedContainerColor = Color.White, unfocusedContainerColor = Color.White,
    focusedBorderColor = Board.board, unfocusedBorderColor = Board.ink,
    focusedLabelColor = Board.board, unfocusedLabelColor = Board.ink2,
    cursorColor = Board.ink,
)

@Composable
fun boardSwitchColors() = SwitchDefaults.colors(
    checkedTrackColor = Board.gold, checkedThumbColor = Board.ink, checkedBorderColor = Board.ink,
    uncheckedTrackColor = Board.silk, uncheckedThumbColor = Board.ink, uncheckedBorderColor = Board.ink,
)

/** Padding for a screen on the board (16 sides). */
val ScreenPadding = PaddingValues(horizontal = Board.Space.s16, vertical = Board.Space.s16)
