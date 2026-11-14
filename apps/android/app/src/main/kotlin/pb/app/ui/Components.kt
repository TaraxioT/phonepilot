package pb.app.ui

import android.animation.ValueAnimator
import android.os.Build
import android.view.HapticFeedbackConstants
import android.view.View
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.keyframes
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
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
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextFieldColors
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import pb.app.R

// Neo primitives (design/system.md "Primitives"): same names on the computer and iPhone where they exist.

/** The OS asked for no animations (Settings → Remove animations: ValueAnimator.areAnimatorsEnabled() is false). */
@Composable
fun reducedMotion(): Boolean = remember { !ValueAnimator.areAnimatorsEnabled() }

private fun ease(p: FloatArray) = CubicBezierEasing(p[0], p[1], p[2], p[3])
val EaseStandard = ease(Neo.Motion.standard)
val EaseOut = ease(Neo.Motion.out)
val EaseIn = ease(Neo.Motion.inEase)
val EaseStamp = ease(Neo.Motion.stampEase)

// ---- haptics (design/system.md "Platform notes: Android") ----

object Haptics {
    /** Primary actions. */
    fun click(v: View) = v.performHapticFeedback(HapticFeedbackConstants.CONTEXT_CLICK)
    /** A setup step done, a task done. */
    fun confirm(v: View) = v.performHapticFeedback(if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY)
    /** Something failed. */
    fun reject(v: View) = v.performHapticFeedback(if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS)
}

// ---- the slab: border, hard shadow, physical press ----

/**
 * Everything raised: a flat [fill], an outline and a hard zero-blur shadow [shadow] down-right, in the theme's shadow
 * colour. Pressing slides the element onto its shadow (90 ms down, 140 ms up); with reduced motion it moves without a
 * transition. Disabled: sunken fill, subtle outline, no shadow.
 */
@Composable
fun Slab(
    modifier: Modifier = Modifier,
    fill: Color,
    shadow: Dp,
    radius: Dp = Neo.Radius.md,
    borderWidth: Dp = Neo.Border.strong,
    enabled: Boolean = true,
    onClick: (() -> Unit)? = null,
    role: Role = Role.Button,
    contentAlignment: Alignment = Alignment.TopStart,
    content: @Composable BoxScope.() -> Unit,
) {
    val c = Neo.colors
    val still = reducedMotion()
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val focused by interaction.collectIsFocusedAsState()
    val down = pressed && enabled && onClick != null
    val press by animateFloatAsState(if (down) 1f else 0f,
        if (still) snap() else tween(if (down) Neo.Motion.press else Neo.Motion.release, easing = if (down) EaseStandard else EaseOut), label = "press")
    val lift = if (enabled) shadow else 0.dp
    val shape = RoundedCornerShape(radius)
    Box(
        modifier
            .drawBehind {
                val o = lift.toPx()
                val r = radius.toPx()
                if (o > 0f) drawRoundRect(c.shadow, Offset(o, o), size, CornerRadius(r))
                if (focused) focusRing(c.focus, r)
            }
            .graphicsLayer { val d = press * lift.toPx(); translationX = d; translationY = d }
            .clip(shape)
            .background(if (enabled) fill else c.surfaceSunken)
            .border(borderWidth, if (enabled) c.border else c.inkSubtle, shape)
            .then(if (onClick != null) Modifier.clickable(interaction, indication = null, enabled = enabled, role = role, onClick = onClick) else Modifier),
        contentAlignment = contentAlignment,
        content = content,
    )
}

/** 3 dp focus ring, 2 dp outside the element and its shadow. */
private fun DrawScope.focusRing(color: Color, radiusPx: Float) {
    val w = Neo.Border.focus.toPx()
    val out = Neo.Border.focusOffset.toPx() + w / 2
    drawRoundRect(color, Offset(-out, -out), Size(size.width + 2 * out, size.height + 2 * out), CornerRadius(radiusPx + out), style = Stroke(w))
}

// ---- buttons ----

enum class ButtonKind { PRIMARY, SECONDARY, DANGER }

/**
 * Neo button. [large] = 52 tall and full width (the phone's main action); otherwise 44 and as wide as its label.
 * [busy]: the label stays, a spinner leads, presses are ignored. Primary presses tick the haptic.
 */
@Composable
fun NeoButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    kind: ButtonKind = ButtonKind.PRIMARY,
    large: Boolean = kind == ButtonKind.PRIMARY,
    enabled: Boolean = true,
    busy: Boolean = false,
    icon: Int? = null,
) {
    val c = Neo.colors
    val view = LocalView.current
    val (fill, ink) = when (kind) {
        ButtonKind.PRIMARY -> c.accent to c.onAccent
        ButtonKind.SECONDARY -> c.surface to c.ink
        ButtonKind.DANGER -> c.danger to c.onDanger
    }
    val m = if (large) modifier.fillMaxWidth().height(Neo.Size.buttonLg) else modifier.heightIn(min = Neo.Size.buttonMd)
    Slab(m.semantics { if (busy) contentDescription = "$text, working" }, fill = fill, shadow = Neo.Shadow.md, radius = Neo.Radius.sm,
        borderWidth = Neo.Border.default, enabled = enabled, contentAlignment = Alignment.Center,
        onClick = { if (!busy) { if (kind == ButtonKind.PRIMARY) Haptics.click(view); onClick() } }) {
        Row(Modifier.padding(horizontal = Neo.Space.s16), verticalAlignment = Alignment.CenterVertically) {
            val tint = if (enabled) ink else c.inkSubtle
            when {
                busy -> { CircularProgressIndicator(Modifier.size(16.dp), color = tint, strokeWidth = 2.dp); Spacer(Modifier.width(Neo.Space.s8)) }
                icon != null -> { Icon(painterResource(icon), null, Modifier.size(20.dp), tint = tint); Spacer(Modifier.width(Neo.Space.s8)) }
            }
            Text(text, style = NeoType.bodyStrong, color = tint)
        }
    }
}

/** No fill, no border: Details, inline links. Accent text, 48 tall hit area. */
@Composable
fun GhostButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, color: Color = Neo.colors.accentText) {
    Box(modifier.heightIn(min = Neo.Size.touchTarget).clip(Neo.shapeSm).clickable(role = Role.Button, onClick = onClick)
        .padding(horizontal = Neo.Space.s8), contentAlignment = Alignment.CenterStart) {
        Text(text, style = NeoType.bodyStrong, color = color)
    }
}

// ---- type helpers ----

/** Card and section label: display face, uppercase, tracked. */
@Composable
fun Label(text: String, modifier: Modifier = Modifier, color: Color = Neo.colors.inkMuted) =
    Text(text.uppercase(), style = NeoType.label, color = color, modifier = modifier.semantics { heading() })

// ---- card ----

/** Surface, strong border, radius 12, hard 4/4 shadow, padding 16; a LABEL header with an optional trailing piece. */
@Composable
fun Card(
    modifier: Modifier = Modifier,
    label: String? = null,
    padded: Boolean = true,
    trailing: (@Composable RowScope.() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    // Leaves room for the shadow so a parent's clip never cuts it.
    Slab(modifier.fillMaxWidth().padding(end = Neo.Shadow.lg, bottom = Neo.Shadow.lg), fill = Neo.colors.surface, shadow = Neo.Shadow.lg) {
        Column(Modifier.fillMaxWidth().padding(if (padded) Neo.Space.s16 else 0.dp)) {
            if (label != null || trailing != null) {
                Row(Modifier.fillMaxWidth().padding(if (padded) 0.dp else Neo.Space.s16).padding(bottom = if (padded) Neo.Space.s12 else 0.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    if (label != null) Label(label, Modifier.weight(1f))
                    trailing?.invoke(this)
                }
            }
            content()
        }
    }
}

/** A thin rule between rows inside a card. */
@Composable
fun Rule(modifier: Modifier = Modifier) = Box(modifier.fillMaxWidth().height(Neo.Border.thin).background(Neo.colors.border.copy(alpha = 0.25f)))

// ---- stamp ----

/** design/system.md "Stamp". */
enum class StampState { PENDING, CURRENT, DONE, FAILED, NEEDS_YOU, SKIPPED }

/**
 * The square that shows a step's state. Entering DONE or FAILED lands hard: scale 1.6 → 1, −8° → 0, 160 ms, its
 * shadow appearing on landing (like the Clicker's DONE stamp). Reduced motion: no animation.
 */
@Composable
fun Stamp(state: StampState, modifier: Modifier = Modifier, size: Dp = Neo.Size.stamp) {
    val c = Neo.colors
    val still = reducedMotion()
    val landing = state == StampState.DONE || state == StampState.FAILED
    val anim = remember { Animatable(1f) }
    var first by remember { mutableStateOf(true) }
    LaunchedEffect(state) {
        if (first) { first = false; anim.snapTo(1f); return@LaunchedEffect } // only live changes animate
        if (landing && !still) { anim.snapTo(0f); anim.animateTo(1f, tween(Neo.Motion.stamp, easing = EaseStamp)) } else anim.snapTo(1f)
    }
    val (fill, ink) = when (state) {
        StampState.PENDING -> c.surface to c.ink
        StampState.CURRENT -> c.working to c.onWorking
        StampState.DONE -> c.success to c.onSuccess
        StampState.FAILED -> c.danger to c.onDanger
        StampState.NEEDS_YOU -> c.warning to c.onWarning
        StampState.SKIPPED -> c.neutral to c.onNeutral
    }
    val t = anim.value
    Canvas(modifier.size(size).clearAndSetSemantics { }.graphicsLayer {
        val s = 1.6f - 0.6f * t
        scaleX = s; scaleY = s; rotationZ = -8f * (1f - t); alpha = t
    }) {
        val b = Neo.Border.default.toPx()
        val r = Neo.Radius.xs.toPx()
        if (landing && t >= 1f) drawRoundRect(c.shadow, Offset(Neo.Shadow.sm.toPx(), Neo.Shadow.sm.toPx()), this.size, CornerRadius(r))
        drawRoundRect(fill, cornerRadius = CornerRadius(r))
        drawRoundRect(c.border, Offset(b / 2, b / 2), Size(this.size.width - b, this.size.height - b), CornerRadius(r - b / 2), style = Stroke(b))
        val w = this.size.width
        val stroke = Stroke(w / 12f * 1.4f, cap = StrokeCap.Round)
        fun line(x1: Float, y1: Float, x2: Float, y2: Float) = drawLine(ink, Offset(w * x1, w * y1), Offset(w * x2, w * y2), stroke.width, StrokeCap.Round)
        when (state) {
            StampState.DONE -> { line(0.27f, 0.52f, 0.43f, 0.68f); line(0.43f, 0.68f, 0.74f, 0.34f) }
            StampState.FAILED -> { line(0.32f, 0.32f, 0.68f, 0.68f); line(0.68f, 0.32f, 0.32f, 0.68f) }
            StampState.NEEDS_YOU -> { line(0.5f, 0.26f, 0.5f, 0.56f); drawCircle(ink, stroke.width * 0.6f, Offset(w * 0.5f, w * 0.72f)) }
            StampState.SKIPPED -> line(0.32f, 0.5f, 0.68f, 0.5f)
            else -> Unit
        }
    }
}

// ---- status dot: the Clicker's light on screen ----

/** design/system.md "Status dot": same colour and motion as the Clicker's LED for the same state. */
enum class DotState { OFFLINE, READY, WORKING, ATTACHING, CONNECTING, SWITCHING, NEEDS_YOU, ERROR }

/**
 * A round dot with a border ring. Motion follows the LED (tokens.json led.patterns), with the level mapped into
 * [0.35, 1] so the dot never vanishes: attaching breathes (3 s), connecting pulses (1 s), switching sweeps (600 ms).
 * Reduced motion: still; the colour and the line next to it carry the state.
 */
@Composable
fun StatusDot(state: DotState, modifier: Modifier = Modifier, size: Dp = Neo.Size.dot) {
    val c = Neo.colors
    val fill = when (state) {
        DotState.OFFLINE -> c.neutral
        DotState.READY -> c.success
        DotState.WORKING -> c.working
        DotState.ATTACHING -> c.accent
        DotState.CONNECTING, DotState.NEEDS_YOU -> c.warning
        DotState.SWITCHING -> c.switching
        DotState.ERROR -> c.danger
    }
    val level = if (reducedMotion()) 1f else when (state) {
        DotState.ATTACHING -> breathe()
        DotState.CONNECTING -> pulse()
        DotState.SWITCHING -> sweep()
        else -> 1f
    }
    Box(modifier.size(size).clearAndSetSemantics { }.drawBehind {
        val b = Neo.Border.default.toPx()
        drawCircle(fill.copy(alpha = 0.35f + 0.65f * level))
        drawCircle(c.border, this.size.minDimension / 2 - b / 2, style = Stroke(b))
    })
}

/** Raised cosine over 3 s, 8% → 100%. */
@Composable
private fun breathe(): Float {
    val t by rememberInfiniteTransition(label = "breathe").animateFloat(0f, 1f, infiniteRepeatable(tween(3_000, easing = LinearEasing)), label = "b")
    return 0.08f + 0.92f * (0.5f - 0.5f * kotlin.math.cos(2 * Math.PI.toFloat() * t))
}

/** Full at the start of each second, linear fade to off over 400 ms. */
@Composable
private fun pulse(): Float {
    val t by rememberInfiniteTransition(label = "pulse").animateFloat(1f, 0f, infiniteRepeatable(keyframes {
        durationMillis = 1_000
        1f at 0
        0f at 400 using LinearEasing
        0f at 1_000
    }), label = "p")
    return t
}

/** Triangle 0 → 1 → 0 over 600 ms. */
@Composable
private fun sweep(): Float {
    val t by rememberInfiniteTransition(label = "sweep").animateFloat(0f, 1f, infiniteRepeatable(tween(300, easing = LinearEasing), RepeatMode.Reverse), label = "s")
    return t
}

// ---- the Clicker glyph ----

enum class GlyphState { BASE, ATTACHED, ELSEWHERE, NONE }

/** design/icons/android/ic_clicker*.xml, tinted. Decorative: the words next to it say the same thing. */
@Composable
fun ClickerGlyph(state: GlyphState, modifier: Modifier = Modifier, size: Dp = Neo.Size.glyphCard, tint: Color = Neo.colors.ink) {
    val res = when (state) {
        GlyphState.BASE -> R.drawable.ic_clicker
        GlyphState.ATTACHED -> R.drawable.ic_clicker_attached
        GlyphState.ELSEWHERE -> R.drawable.ic_clicker_elsewhere
        GlyphState.NONE -> R.drawable.ic_clicker_none
    }
    Icon(painterResource(res), contentDescription = null, modifier = modifier.size(size), tint = tint)
}

// ---- the setup step list ----

/** One row of a [StepList]. [action] shows under the row only while it is the current one. */
data class StepRow(
    val key: String,
    val title: String,
    val state: StampState,
    val detail: String? = null,
    val action: (@Composable ColumnScope.() -> Unit)? = null,
)

/**
 * design/system.md "Setup step list": a 28 stamp per step, title, a muted detail, and the current step's action. A
 * 2.5 line joins the stamps' centres: border colour up to the current step, neutral after it. The line is drawn behind
 * the column from the stamps' measured centres, so rows can be any height. A step landing done ticks the haptic.
 */
@Composable
fun StepList(rows: List<StepRow>, modifier: Modifier = Modifier) {
    val c = Neo.colors
    val view = LocalView.current
    val density = LocalDensity.current
    val stampTop = 2.dp
    val centre = with(density) { (stampTop + Neo.Size.stampLarge / 2).toPx() }
    val centres = remember { mutableStateMapOf<String, Float>() }
    val reached = rows.indexOfLast { it.state != StampState.PENDING }.coerceAtLeast(0)
    Column(modifier.fillMaxWidth().drawBehind {
        val x = Neo.Size.stampLarge.toPx() / 2
        val w = Neo.Border.strong.toPx()
        for (i in 0 until rows.lastIndex) {
            val y0 = centres[rows[i].key] ?: continue
            val y1 = centres[rows[i + 1].key] ?: continue
            drawLine(if (i < reached) c.border else c.neutral, Offset(x, y0), Offset(x, y1), w)
        }
    }, verticalArrangement = Arrangement.spacedBy(Neo.Space.s20)) {
        rows.forEach { row ->
            key(row.key) {
                var was by remember { mutableStateOf(row.state) }
                LaunchedEffect(row.state) {
                    if (row.state != was) {
                        if (row.state == StampState.DONE) Haptics.confirm(view)
                        if (row.state == StampState.FAILED) Haptics.reject(view)
                        was = row.state
                    }
                }
                Row(Modifier.fillMaxWidth().onPlaced { centres[row.key] = it.positionInParent().y + centre }) {
                    Box(Modifier.padding(top = stampTop)) { Stamp(row.state, size = Neo.Size.stampLarge) }
                    Spacer(Modifier.width(Neo.Space.s16))
                    Column(Modifier.weight(1f).semantics(mergeDescendants = row.action == null) {
                        contentDescription = "${row.title}: ${words(row.state)}${row.detail?.let { ". $it" } ?: ""}"
                    }) {
                        Text(row.title, style = NeoType.heading, color = if (row.state == StampState.PENDING) c.inkMuted else c.ink)
                        if (row.detail != null) Text(row.detail, style = NeoType.small, color = if (row.state == StampState.FAILED) c.dangerText else c.inkMuted)
                        if (row.action != null) Column(Modifier.padding(top = Neo.Space.s12), verticalArrangement = Arrangement.spacedBy(Neo.Space.s12)) { row.action.invoke(this) }
                    }
                }
            }
        }
    }
}

private fun words(s: StampState) = when (s) {
    StampState.PENDING -> "to do"
    StampState.CURRENT -> "in progress"
    StampState.DONE -> "done"
    StampState.FAILED -> "didn't work"
    StampState.NEEDS_YOU -> "needs you"
    StampState.SKIPPED -> "not needed"
}

// ---- notes ----

/** A one-line message: danger-filled for errors, sunken otherwise. Nothing when [text] is null. */
@Composable
fun Banner(text: String?, modifier: Modifier = Modifier, error: Boolean = true) {
    if (text == null) return
    val c = Neo.colors
    Row(modifier.fillMaxWidth().clip(Neo.shapeSm).background(if (error) c.danger else c.surfaceSunken)
        .border(Neo.Border.default, c.border, Neo.shapeSm).padding(horizontal = Neo.Space.s12, vertical = Neo.Space.s12)
        .semantics(mergeDescendants = true) {}, verticalAlignment = Alignment.Top) {
        if (error) { Stamp(StampState.FAILED, Modifier.padding(top = 1.dp)); Spacer(Modifier.width(Neo.Space.s12)) }
        Text(text, style = if (error) NeoType.smallStrong else NeoType.small, color = if (error) c.onDanger else c.inkMuted, modifier = Modifier.weight(1f))
    }
}

/** 0–4 signal bars. */
@Composable
fun SignalBars(bars: Int, modifier: Modifier = Modifier) {
    val on = Neo.colors.ink
    val off = Neo.colors.neutral
    Canvas(modifier.size(width = 18.dp, height = 14.dp).clearAndSetSemantics { }) {
        val w = size.width / 4f
        for (i in 0 until 4) {
            val h = size.height * (i + 1) / 4f
            drawRect(if (i < bars) on else off, Offset(i * w + w * 0.15f, size.height - h), Size(w * 0.7f, h))
        }
    }
}

/** Text fields: ink text, surface fill, border; accent when focused. */
@Composable
fun neoFieldColors(): TextFieldColors {
    val c = Neo.colors
    return OutlinedTextFieldDefaults.colors(
        focusedTextColor = c.ink, unfocusedTextColor = c.ink, disabledTextColor = c.inkSubtle,
        focusedContainerColor = c.surface, unfocusedContainerColor = c.surface,
        focusedBorderColor = c.focus, unfocusedBorderColor = c.border,
        focusedLabelColor = c.accentText, unfocusedLabelColor = c.inkMuted, cursorColor = c.ink,
    )
}

@Composable
fun VSpace(h: Dp) = Spacer(Modifier.height(h))

/** Text in the theme's muted ink. */
@Composable
fun Muted(text: String, modifier: Modifier = Modifier, style: TextStyle = NeoType.small) = Text(text, style = style, color = Neo.colors.inkMuted, modifier = modifier)
