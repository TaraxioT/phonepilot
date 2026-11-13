package pb.app.ui

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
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
 * "Console" (design/system.md), dark values from design/tokens.json. The apps are dark only. Change a value in
 * tokens.json first, then here.
 */
object Console {
    val ground = Color(0xFF0F172A)
    val surface = Color(0xFF151D36)
    val surface2 = Color(0xFF1C2546)
    val line = Color(0xFF2A3459)
    val ink = Color(0xFFE8EAF6)
    val ink2 = Color(0xFF9BA3C4)
    val accent = Color(0xFF22D3EE)
    val onAccent = Color(0xFF0F172A)
    /** The board, and nothing else. */
    val board = Color(0xFFA78BFA)
    val ok = Color(0xFF34D399)
    val warn = Color(0xFFFBBF24)
    val danger = Color(0xFFF87171)
    val onDanger = Color(0xFF0F172A)
    val lampOff = Color(0xFF4A5375)
    val focus = Color(0xFF22D3EE)
    val qrTile = Color(0xFFFFFFFF)

    /** Only on the pairing hero and the Ready screen. #312E81 → #0F172A at 135°. */
    val gradientFrom = Color(0xFF312E81)
    val gradientTo = Color(0xFF0F172A)
    fun brandGradient(): Brush = Brush.linearGradient(
        colors = listOf(gradientFrom, gradientTo),
        // 135° (CSS): top-left to bottom-right. Infinite end so it spans whatever it fills.
        start = Offset.Zero, end = Offset(Float.POSITIVE_INFINITY, Float.POSITIVE_INFINITY),
    )

    object Radius {
        val sm = 8.dp
        val md = 12.dp
        val lg = 20.dp
    }
    val shapeSm = RoundedCornerShape(Radius.sm)
    val shapeMd = RoundedCornerShape(Radius.md)
    val shapeLg = RoundedCornerShape(Radius.lg)
    val shapePill = CircleShape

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
    val lampSize = 10.dp
    const val lampPulseMs = 1600
    const val fastMs = 150
    const val baseMs = 200
    val easing = CubicBezierEasing(0.2f, 0f, 0f, 1f)
}

/** Faces as Google downloadable fonts (Play services provider; nothing bundled). Until one arrives, the system face shows. */
object ConsoleFonts {
    private val provider = GoogleFont.Provider(
        providerAuthority = "com.google.android.gms.fonts",
        providerPackage = "com.google.android.gms",
        certificates = R.array.com_google_android_gms_fonts_certs,
    )
    private fun family(name: String, vararg weights: FontWeight) =
        FontFamily(weights.map { Font(googleFont = GoogleFont(name), fontProvider = provider, weight = it) })

    val legend = family("Barlow Semi Condensed", FontWeight.SemiBold, FontWeight.Medium)
    /** Atkinson Hyperlegible ships 400 and 700; 600 resolves to 700. */
    val body = family("Atkinson Hyperlegible", FontWeight.Normal, FontWeight.Bold)
    val mono = family("IBM Plex Mono", FontWeight.Normal, FontWeight.Medium)
}

/** The type scale (design/system.md "Type"). */
object ConsoleType {
    val display = TextStyle(fontFamily = ConsoleFonts.body, fontSize = 32.sp, lineHeight = 38.sp, fontWeight = FontWeight.SemiBold)
    val title = TextStyle(fontFamily = ConsoleFonts.body, fontSize = 22.sp, lineHeight = 28.sp, fontWeight = FontWeight.SemiBold)
    val body = TextStyle(fontFamily = ConsoleFonts.body, fontSize = 16.sp, lineHeight = 24.sp, fontWeight = FontWeight.Normal)
    val bodyStrong = body.copy(fontWeight = FontWeight.SemiBold)
    val small = TextStyle(fontFamily = ConsoleFonts.body, fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.Normal)
    /** Write the text in UPPERCASE (Compose has no text-transform). */
    val legend = TextStyle(fontFamily = ConsoleFonts.legend, fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 0.08.em)
    val mono = TextStyle(fontFamily = ConsoleFonts.mono, fontSize = 13.sp, lineHeight = 18.sp, fontWeight = FontWeight.Normal)
}

private val Scheme = darkColorScheme(
    primary = Console.accent, onPrimary = Console.onAccent,
    primaryContainer = Console.surface2, onPrimaryContainer = Console.ink,
    secondary = Console.board, onSecondary = Console.ground,
    secondaryContainer = Console.surface2, onSecondaryContainer = Console.ink,
    tertiary = Console.board, onTertiary = Console.ground,
    background = Console.ground, onBackground = Console.ink,
    surface = Console.ground, onSurface = Console.ink,
    surfaceVariant = Console.surface2, onSurfaceVariant = Console.ink2,
    surfaceTint = Color.Transparent,
    surfaceContainerLowest = Console.ground, surfaceContainerLow = Console.surface,
    surfaceContainer = Console.surface, surfaceContainerHigh = Console.surface2, surfaceContainerHighest = Console.surface2,
    inverseSurface = Console.ink, inverseOnSurface = Console.ground, inversePrimary = Console.onAccent,
    outline = Console.line, outlineVariant = Console.line,
    error = Console.danger, onError = Console.onDanger,
    errorContainer = Console.surface2, onErrorContainer = Console.danger,
    scrim = Color(0xCC000000),
)

private val Type = Typography().let { t ->
    t.copy(
        displaySmall = ConsoleType.display,
        headlineLarge = ConsoleType.display,
        headlineMedium = ConsoleType.title,
        headlineSmall = ConsoleType.title,
        titleLarge = ConsoleType.title,
        titleMedium = ConsoleType.bodyStrong,
        titleSmall = ConsoleType.small.copy(fontWeight = FontWeight.SemiBold),
        bodyLarge = ConsoleType.body,
        bodyMedium = ConsoleType.small,
        bodySmall = ConsoleType.small,
        labelLarge = ConsoleType.bodyStrong,
        labelMedium = ConsoleType.legend,
        labelSmall = ConsoleType.legend,
    )
}

private val ConsoleShapes = Shapes(
    extraSmall = Console.shapeSm, small = Console.shapeSm, medium = Console.shapeMd, large = Console.shapeLg, extraLarge = Console.shapeLg,
)

/** Dark only. */
@Composable
fun PhoneBridgeTheme(content: @Composable () -> Unit) =
    MaterialTheme(colorScheme = Scheme, typography = Type, shapes = ConsoleShapes, content = content)
