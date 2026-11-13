package pb.app.ui

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.googlefonts.Font
import androidx.compose.ui.text.googlefonts.GoogleFont
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import pb.app.R

/**
 * "Board" (design/system.md "Phone app: Board"), values from design/tokens.json `shared` + `app`: the app looks like
 * the PCB that drives the phone. Purple solder mask, gold pads, white silkscreen, ink outlines and hard shadows.
 * Dark purple only. Change a value in tokens.json first, then here.
 */
object Board {
    // ---- raw roles (tokens.json app.color) ----
    /** Solder-mask purple: the page ground. */
    val board = Color(0xFF4B2A86)
    /** Deeper panels on the board. */
    val boardDeep = Color(0xFF341C61)
    /** Silkscreen: cards and text on purple. */
    val silk = Color(0xFFF6F2FF)
    /** Borders, shadows, text on silk. */
    val ink = Color(0xFF140B26)
    val ink2 = Color(0xFF4C3F6B)
    val onBoard = Color(0xFFF6F2FF)
    val onBoard2 = Color(0xFFC9BDE8)
    /** ENIG pads: the one action colour (primary buttons, completed pads, the filled trace). */
    val gold = Color(0xFFF2B632)
    val onGold = Color(0xFF140B26)
    /** Live / working. */
    val live = Color(0xFF22D3EE)
    val ok = Color(0xFF2BD576)
    val danger = Color(0xFFFF5A5F)
    val off = Color(0xFF8C7FB0)
    val focus = Color(0xFF22D3EE)
    val qrTile = Color(0xFFFFFFFF)

    // ---- shared neobrutalist rules (tokens.json shared) ----
    val border = 2.5.dp
    /** Hard, zero-blur ink shadow offsets. */
    val shadowCard = 4.dp
    val shadowControl = 3.dp
    const val pressMs = 100
    /** One blink period: on for half, off for half (stepped, not a pulse). */
    const val blinkMs = 1200
    const val traceFillMs = 450
    val focusWidth = 3.dp
    val focusGap = 2.dp

    val radius = 6.dp
    val shape = RoundedCornerShape(radius)

    /** Pad lamp (tokens.json app.pad). */
    val padSize = 22.dp
    val padVia = 6.dp
    val traceWidth = 4.dp

    /** Spacing scale 4, 8, 12, 16, 24, 32, 48. Screen padding is s16 on phones. */
    object Space {
        val s4 = 4.dp
        val s8 = 8.dp
        val s12 = 12.dp
        val s16 = 16.dp
        val s24 = 24.dp
        val s32 = 32.dp
        val s48 = 48.dp
    }

    val touchTarget = 48.dp
    val buttonHeight = 52.dp
}

/** Faces as Google downloadable fonts (Play services provider; nothing bundled). Until one arrives, the system face shows. */
object BoardFonts {
    private val provider = GoogleFont.Provider(
        providerAuthority = "com.google.android.gms.fonts",
        providerPackage = "com.google.android.gms",
        certificates = R.array.com_google_android_gms_fonts_certs,
    )
    private fun family(name: String, vararg weights: FontWeight) =
        FontFamily(weights.map { Font(googleFont = GoogleFont(name), fontProvider = provider, weight = it) })

    /** Angular, silkscreen-like: titles and legends only. */
    val display = family("Chakra Petch", FontWeight.Bold)
    /** Atkinson Hyperlegible ships 400 and 700. */
    val body = family("Atkinson Hyperlegible", FontWeight.Normal, FontWeight.Bold)
    val mono = family("JetBrains Mono", FontWeight.Normal)
}

/** The type scale (tokens.json app.type). Display styles are uppercase: write the text with .uppercase(). */
object BoardType {
    val display = TextStyle(fontFamily = BoardFonts.display, fontSize = 30.sp, lineHeight = 34.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.01.em)
    val title = TextStyle(fontFamily = BoardFonts.display, fontSize = 20.sp, lineHeight = 24.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.02.em)
    /** A checklist row's name: the display face between title and label. */
    val row = TextStyle(fontFamily = BoardFonts.display, fontSize = 16.sp, lineHeight = 20.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.04.em)
    val body = TextStyle(fontFamily = BoardFonts.body, fontSize = 16.sp, lineHeight = 22.sp, fontWeight = FontWeight.Normal)
    val strong = body.copy(fontWeight = FontWeight.Bold)
    val small = TextStyle(fontFamily = BoardFonts.body, fontSize = 14.sp, lineHeight = 19.sp, fontWeight = FontWeight.Normal)
    val smallStrong = small.copy(fontWeight = FontWeight.Bold)
    /** Silkscreen legend. */
    val label = TextStyle(fontFamily = BoardFonts.display, fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.08.em)
    val mono = TextStyle(fontFamily = BoardFonts.mono, fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Normal)
}

/**
 * Text colours for what the content sits on: the purple board (silk text, gold links) or a silk card (ink text,
 * purple links). [Card] switches to [OnSilk]; components read [Ink] instead of a fixed colour.
 */
@Immutable
data class Inks(val fg: Color, val fg2: Color, val link: Color)

val OnBoard = Inks(fg = Board.onBoard, fg2 = Board.onBoard2, link = Board.gold)
val OnSilk = Inks(fg = Board.ink, fg2 = Board.ink2, link = Board.board)

val LocalInks = staticCompositionLocalOf { OnBoard }

object Ink {
    val fg: Color @Composable @ReadOnlyComposable get() = LocalInks.current.fg
    val fg2: Color @Composable @ReadOnlyComposable get() = LocalInks.current.fg2
    val link: Color @Composable @ReadOnlyComposable get() = LocalInks.current.link
}

/** Content on [inks] (also sets Material's content colour, for icons). */
@Composable
fun WithInks(inks: Inks, content: @Composable () -> Unit) =
    CompositionLocalProvider(LocalInks provides inks, LocalContentColor provides inks.fg, content = content)

private val Scheme = darkColorScheme(
    primary = Board.gold, onPrimary = Board.onGold,
    primaryContainer = Board.gold, onPrimaryContainer = Board.onGold,
    secondary = Board.live, onSecondary = Board.ink,
    secondaryContainer = Board.boardDeep, onSecondaryContainer = Board.onBoard,
    tertiary = Board.live, onTertiary = Board.ink,
    background = Board.board, onBackground = Board.onBoard,
    surface = Board.board, onSurface = Board.onBoard,
    surfaceVariant = Board.boardDeep, onSurfaceVariant = Board.onBoard2,
    surfaceTint = Color.Transparent,
    surfaceContainerLowest = Board.boardDeep, surfaceContainerLow = Board.boardDeep,
    surfaceContainer = Board.silk, surfaceContainerHigh = Board.silk, surfaceContainerHighest = Board.silk,
    inverseSurface = Board.silk, inverseOnSurface = Board.ink, inversePrimary = Board.board,
    outline = Board.ink, outlineVariant = Board.ink2,
    error = Board.danger, onError = Board.ink,
    errorContainer = Board.danger, onErrorContainer = Board.ink,
    scrim = Color(0xCC140B26),
)

private val Type = Typography().let { t ->
    t.copy(
        displaySmall = BoardType.display,
        headlineLarge = BoardType.display,
        headlineMedium = BoardType.title,
        headlineSmall = BoardType.title,
        titleLarge = BoardType.title,
        titleMedium = BoardType.strong,
        titleSmall = BoardType.smallStrong,
        bodyLarge = BoardType.body,
        bodyMedium = BoardType.small,
        bodySmall = BoardType.small,
        labelLarge = BoardType.strong,
        labelMedium = BoardType.label,
        labelSmall = BoardType.label,
    )
}

private val BoardShapes = Shapes(
    extraSmall = Board.shape, small = Board.shape, medium = Board.shape, large = Board.shape, extraLarge = Board.shape,
)

/** Dark purple only. */
@Composable
fun PhoneBridgeTheme(content: @Composable () -> Unit) =
    MaterialTheme(colorScheme = Scheme, typography = Type, shapes = BoardShapes) { WithInks(OnBoard, content) }
