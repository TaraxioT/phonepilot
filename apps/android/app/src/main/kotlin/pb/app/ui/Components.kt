package pb.app.ui

import android.provider.Settings
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import pb.app.R

// Console components (design/system.md "Components"): same names on web and iOS.

/** The adaptive icon's two layers (Compose can't draw an <adaptive-icon> directly). */
@Composable
fun AppIcon(size: Dp, modifier: Modifier = Modifier) {
    Box(modifier.size(size).clip(RoundedCornerShape(size * 0.28f))) {
        Image(painterResource(R.drawable.ic_launcher_background), null, Modifier.fillMaxSize())
        // The foreground is drawn for a 108-unit canvas of which 72 show; scale it up to fill.
        Image(painterResource(R.drawable.ic_launcher_foreground), null, Modifier.fillMaxSize().graphicsLayer { scaleX = 1.5f; scaleY = 1.5f })
    }
}

/** Silkscreen caption: condensed, uppercase, wide tracking. */
@Composable
fun Legend(text: String, modifier: Modifier = Modifier, color: Color = Console.ink2) =
    Text(text.uppercase(), style = ConsoleType.legend, color = color, modifier = modifier)

/** Filled accent, height 52, full width. One per screen. */
@Composable
fun PrimaryButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) =
    Button(onClick = onClick, enabled = enabled, shape = Console.shapeMd,
        colors = ButtonDefaults.buttonColors(containerColor = Console.accent, contentColor = Console.onAccent,
            disabledContainerColor = Console.surface2, disabledContentColor = Console.ink2),
        modifier = modifier.fillMaxWidth().height(Console.buttonHeight)) { Text(text, style = ConsoleType.bodyStrong) }

/** Transparent, 1 px line, ink text. [compact] = a trailing one-tap fix inside a row (still a 48 dp target). */
@Composable
fun SecondaryButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, compact: Boolean = false) =
    OutlinedButton(onClick = onClick, enabled = enabled, shape = Console.shapeMd,
        border = BorderStroke(1.dp, Console.line),
        colors = ButtonDefaults.outlinedButtonColors(contentColor = Console.ink, disabledContentColor = Console.ink2),
        contentPadding = if (compact) PaddingValues(horizontal = 14.dp) else ButtonDefaults.ContentPadding,
        modifier = if (compact) modifier.heightIn(min = Console.touchTarget) else modifier.fillMaxWidth().height(Console.buttonHeight),
    ) { Text(text, style = if (compact) ConsoleType.small.copy(fontWeight = ConsoleType.bodyStrong.fontWeight) else ConsoleType.bodyStrong) }

/** A quiet text link in the accent colour ("Scan a different code"). */
@Composable
fun LinkButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier) =
    TextButton(onClick = onClick, modifier = modifier.heightIn(min = Console.touchTarget)) { Text(text, style = ConsoleType.small, color = Console.accent) }

/** `surface`, 1 px `line`, radius lg, padding 16; optional legend above an optional title. */
@Composable
fun Card(modifier: Modifier = Modifier, legend: String? = null, title: String? = null, padded: Boolean = true, content: @Composable ColumnScope.() -> Unit) {
    Column(modifier.fillMaxWidth().clip(Console.shapeLg).background(Console.surface).border(1.dp, Console.line, Console.shapeLg)
        .padding(if (padded) Console.Space.s16 else 0.dp)) {
        if (legend != null || title != null) {
            Column(Modifier.padding(if (padded) 0.dp else Console.Space.s16).padding(bottom = if (padded) Console.Space.s12 else 0.dp)) {
                if (legend != null) Legend(legend)
                if (title != null) { if (legend != null) Spacer(Modifier.height(Console.Space.s4)); Text(title, style = ConsoleType.title, color = Console.ink) }
            }
        }
        content()
    }
}

@Composable
fun LineDivider(modifier: Modifier = Modifier) = HorizontalDivider(modifier, thickness = 1.dp, color = Console.line)

enum class LampState { OK, WARN, DANGER, OFF, WORKING }

private fun LampState.color() = when (this) {
    LampState.OK -> Console.ok
    LampState.WARN -> Console.warn
    LampState.DANGER -> Console.danger
    LampState.OFF -> Console.lampOff
    LampState.WORKING -> Console.accent
}

private fun LampState.words() = when (this) {
    LampState.OK -> "ok"
    LampState.WARN -> "needs attention"
    LampState.DANGER -> "problem"
    LampState.OFF -> "off"
    LampState.WORKING -> "working"
}

/** Whether the user turned animations off (Developer options / Remove animations): then nothing pulses. */
@Composable
fun animationsOff(): Boolean {
    val ctx = LocalContext.current
    return remember { Settings.Global.getFloat(ctx.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f }
}

/** The 10 dp dot. Pulses (1.6 s) only while WORKING, and not at all with animations off. */
@Composable
fun LampDot(state: LampState, modifier: Modifier = Modifier) {
    val color by animateColorAsState(state.color(), tween(Console.baseMs, easing = Console.easing), label = "lamp")
    val pulse = state == LampState.WORKING && !animationsOff()
    val alpha = if (pulse) {
        val t = rememberInfiniteTransition(label = "pulse")
        t.animateFloat(1f, 0.3f, infiniteRepeatable(tween(Console.lampPulseMs / 2, easing = Console.easing), RepeatMode.Reverse), label = "a").value
    } else 1f
    Box(modifier.size(Console.touchTarget / 2), contentAlignment = Alignment.Center) {
        if (pulse) Box(Modifier.size(Console.lampSize * 2).graphicsLayer { this.alpha = (1f - alpha) * 0.5f }.clip(Console.shapePill).background(color.copy(alpha = 0.35f)))
        Box(Modifier.size(Console.lampSize).graphicsLayer { this.alpha = alpha }.clip(Console.shapePill).background(color))
    }
}

/** Dot + LEGEND + optional value ("BOARD · online"). */
@Suppress("ModifierParameter") // value is positional at every call site
@Composable
fun Lamp(state: LampState, legend: String, value: String? = null, modifier: Modifier = Modifier) {
    Row(modifier.semantics(mergeDescendants = true) { contentDescription = "$legend: ${value ?: state.words()}" },
        verticalAlignment = Alignment.CenterVertically) {
        LampDot(state)
        Spacer(Modifier.width(Console.Space.s4))
        Legend(legend, color = Console.ink)
        if (value != null) {
            Text("  ·  ", style = ConsoleType.legend, color = Console.ink2)
            Text(value, style = ConsoleType.small, color = Console.ink2)
        }
    }
}

/** Lamp + label + value + an optional trailing one-tap fix. */
@Suppress("ModifierParameter") // value is positional at every call site
@Composable
fun StatusRow(state: LampState, label: String, value: String? = null, modifier: Modifier = Modifier, action: (@Composable RowScope.() -> Unit)? = null) {
    Row(modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = Console.Space.s12, vertical = Console.Space.s8),
        verticalAlignment = Alignment.CenterVertically) {
        LampDot(state)
        Spacer(Modifier.width(Console.Space.s8))
        Column(Modifier.weight(1f)) {
            Text(label, style = ConsoleType.bodyStrong, color = Console.ink)
            if (value != null) Text(value, style = ConsoleType.small, color = Console.ink2)
        }
        if (action != null) { Spacer(Modifier.width(Console.Space.s8)); action() }
    }
}

/** One row of a [Checklist]. [content] is the current row's one inline action; it only shows while [current]. */
data class ChecklistItem(
    val key: String,
    val label: String,
    val state: LampState,
    val value: String? = null,
    val current: Boolean = false,
    val content: (@Composable ColumnScope.() -> Unit)? = null,
)

/** The setup flow: rows that tick themselves; the current row opens its one action inline. */
@Composable
fun Checklist(items: List<ChecklistItem>, modifier: Modifier = Modifier) {
    Card(modifier, padded = false) {
        items.forEachIndexed { i, item ->
            if (i > 0) LineDivider(Modifier.padding(horizontal = Console.Space.s16))
            Column(Modifier.fillMaxWidth().background(if (item.current) Console.surface2 else Color.Transparent)) {
                StatusRow(item.state, item.label, item.value)
                AnimatedVisibility(item.current && item.content != null,
                    enter = fadeIn(tween(Console.baseMs, easing = Console.easing)) + expandVertically(tween(Console.baseMs, easing = Console.easing)),
                    exit = fadeOut(tween(Console.fastMs)) + shrinkVertically(tween(Console.fastMs))) {
                    Column(Modifier.fillMaxWidth().padding(start = 44.dp, end = Console.Space.s16, bottom = Console.Space.s16),
                        verticalArrangement = Arrangement.spacedBy(Console.Space.s12)) { item.content?.invoke(this) }
                }
            }
        }
    }
}

/** A quiet note (surface2, ink2). */
@Composable
fun Note(text: String, modifier: Modifier = Modifier) =
    Text(text, style = ConsoleType.small, color = Console.ink2,
        modifier = modifier.fillMaxWidth().clip(Console.shapeMd).background(Console.surface2).padding(Console.Space.s12))

/** A one-line error with a danger lamp. Nothing when [text] is null. */
@Composable
fun ErrorText(text: String?, modifier: Modifier = Modifier) {
    if (text == null) return
    Row(modifier.fillMaxWidth().clip(Console.shapeMd).border(1.dp, Console.danger.copy(alpha = 0.5f), Console.shapeMd).padding(Console.Space.s8),
        verticalAlignment = Alignment.CenterVertically) {
        LampDot(LampState.DANGER)
        Spacer(Modifier.width(Console.Space.s4))
        Text(text, style = ConsoleType.small, color = Console.ink, modifier = Modifier.weight(1f))
    }
}

/** 0–4 Wi-Fi/Bluetooth signal bars. */
@Composable
fun SignalBars(bars: Int, modifier: Modifier = Modifier, color: Color = Console.accent) {
    val dim = Console.lampOff
    Canvas(modifier.size(width = 20.dp, height = 16.dp)) {
        val w = size.width / 4f
        for (i in 0 until 4) {
            val h = size.height * (i + 1) / 4f
            drawRoundRect(if (i < bars) color else dim, Offset(i * w + w * 0.15f, size.height - h), Size(w * 0.7f, h), CornerRadius(2f, 2f))
        }
    }
}

/** App icon, name and an optional trailing control: the top of Status and Settings. */
@Composable
fun BrandHeader(modifier: Modifier = Modifier, legend: String = "PhoneBridge", title: String = "This phone", trailing: @Composable RowScope.() -> Unit = {}) {
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        AppIcon(36.dp)
        Spacer(Modifier.width(Console.Space.s12))
        Column(Modifier.weight(1f)) {
            Legend(legend)
            Text(title, style = ConsoleType.title, color = Console.ink)
        }
        trailing()
    }
}

@Composable
fun VSpace(h: Dp) = Spacer(Modifier.height(h))
