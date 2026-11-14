package pb.app.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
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
 * "Neo" (design/system.md, design/tokens.json): one neobrutalist system for the computer and both phone apps. White
 * and near-black surfaces, ink outlines, hard zero-blur shadows, one blue for actions; colour only ever means state,
 * the same state the Clicker's light shows. Light and dark follow the system. Change a value in tokens.json first.
 */
@Immutable
data class NeoColors(
    val canvas: Color, val surface: Color, val surfaceSunken: Color, val surfaceSelected: Color,
    val ink: Color, val inkMuted: Color, val inkSubtle: Color,
    val border: Color, val shadow: Color, val focus: Color, val scrim: Color,
    val accent: Color, val onAccent: Color, val accentPressed: Color, val accentText: Color,
    val success: Color, val onSuccess: Color, val successText: Color,
    val working: Color, val onWorking: Color, val workingText: Color,
    val warning: Color, val onWarning: Color, val warningText: Color,
    val danger: Color, val onDanger: Color, val dangerText: Color,
    val switching: Color, val onSwitching: Color, val switchingText: Color,
    val neutral: Color, val onNeutral: Color,
    val screenBackdrop: Color, val tapMarker: Color, val tapMarkerRing: Color,
    val dark: Boolean,
)

/** tokens.json color.light */
val NeoLight = NeoColors(
    canvas = Color(0xFFE8EBF1), surface = Color(0xFFFFFFFF), surfaceSunken = Color(0xFFF3F5F8), surfaceSelected = Color(0xFFDCE5FF),
    ink = Color(0xFF111318), inkMuted = Color(0xFF4A5061), inkSubtle = Color(0xFF5D6476),
    border = Color(0xFF111318), shadow = Color(0xFF111318), focus = Color(0xFF2563EB), scrim = Color(0x73111318),
    accent = Color(0xFF2563EB), onAccent = Color(0xFFFFFFFF), accentPressed = Color(0xFF1D4FD0), accentText = Color(0xFF1D4ED8),
    success = Color(0xFF2BD576), onSuccess = Color(0xFF111318), successText = Color(0xFF0A7A3C),
    working = Color(0xFF22D3EE), onWorking = Color(0xFF111318), workingText = Color(0xFF0B6E85),
    warning = Color(0xFFF2B632), onWarning = Color(0xFF111318), warningText = Color(0xFF8A5800),
    danger = Color(0xFFFF5A5F), onDanger = Color(0xFF111318), dangerText = Color(0xFFC21F2C),
    switching = Color(0xFFA855F7), onSwitching = Color(0xFF111318), switchingText = Color(0xFF7A2BC9),
    neutral = Color(0xFF9AA0AE), onNeutral = Color(0xFF111318),
    screenBackdrop = Color(0xFF0B0D12), tapMarker = Color(0xFF22D3EE), tapMarkerRing = Color(0xFF111318),
    dark = false,
)

/** tokens.json color.dark */
val NeoDark = NeoColors(
    canvas = Color(0xFF0C0E13), surface = Color(0xFF161922), surfaceSunken = Color(0xFF10131A), surfaceSelected = Color(0xFF1C2849),
    ink = Color(0xFFEEF1F7), inkMuted = Color(0xFFAAB2C3), inkSubtle = Color(0xFF8D95A8),
    border = Color(0xFFC3C9D6), shadow = Color(0xFF4A5163), focus = Color(0xFF8AB4FF), scrim = Color(0xA6000000),
    accent = Color(0xFF2563EB), onAccent = Color(0xFFFFFFFF), accentPressed = Color(0xFF1D4FD0), accentText = Color(0xFF8AB4FF),
    success = Color(0xFF2BD576), onSuccess = Color(0xFF0C0E13), successText = Color(0xFF2BD576),
    working = Color(0xFF22D3EE), onWorking = Color(0xFF0C0E13), workingText = Color(0xFF22D3EE),
    warning = Color(0xFFF2B632), onWarning = Color(0xFF0C0E13), warningText = Color(0xFFF2B632),
    danger = Color(0xFFFF5A5F), onDanger = Color(0xFF0C0E13), dangerText = Color(0xFFFF7378),
    switching = Color(0xFFA855F7), onSwitching = Color(0xFF0C0E13), switchingText = Color(0xFFC084FC),
    neutral = Color(0xFF565D6E), onNeutral = Color(0xFFEEF1F7),
    screenBackdrop = Color(0xFF05060A), tapMarker = Color(0xFF22D3EE), tapMarkerRing = Color(0xFF0C0E13),
    dark = true,
)

val LocalNeoColors = staticCompositionLocalOf { NeoLight }

/** Sizes, borders, shadows and motion from tokens.json. Colours come from [colors] (the current theme). */
object Neo {
    val colors: NeoColors @Composable @ReadOnlyComposable get() = LocalNeoColors.current

    object Space {
        val s2 = 2.dp; val s4 = 4.dp; val s8 = 8.dp; val s12 = 12.dp; val s16 = 16.dp; val s20 = 20.dp
        val s24 = 24.dp; val s32 = 32.dp; val s40 = 40.dp; val s48 = 48.dp; val s64 = 64.dp
    }

    object Radius {
        val xs = 4.dp; val sm = 8.dp; val md = 12.dp; val sheet = 20.dp
    }

    object Border {
        val thin = 1.5.dp; val default = 2.dp; val strong = 2.5.dp; val focus = 3.dp; val focusOffset = 2.dp
    }

    /** Hard offset shadows, zero blur: [x = y]. */
    object Shadow {
        val sm = 2.dp; val md = 3.dp; val lg = 4.dp; val xl = 6.dp
    }

    object Size {
        val touchTarget = 48.dp
        val buttonMd = 44.dp
        val buttonLg = 52.dp
        val stamp = 20.dp
        val stampLarge = 28.dp
        val dot = 12.dp
        val dotLarge = 16.dp
        val glyphRow = 16.dp
        val glyphCard = 24.dp
        val glyphHero = 48.dp
        val topBar = 56.dp
    }

    /** Compact < 600 dp: one column. Large: two columns of at most 560. */
    val largeMin = 600.dp
    val columnMax = 560.dp

    object Motion {
        const val press = 90
        const val release = 140
        const val fast = 120
        const val base = 200
        const val medium = 240
        const val slow = 300
        const val blink = 1200
        const val stamp = 160
        const val pagePush = 280
        const val pagePop = 240
        /** cubic-bezier control points (tokens.json motion.easing). */
        val standard = floatArrayOf(0.2f, 0f, 0f, 1f)
        val out = floatArrayOf(0.16f, 1f, 0.3f, 1f)
        val inEase = floatArrayOf(0.4f, 0f, 1f, 1f)
        val stampEase = floatArrayOf(0.6f, 0f, 0.9f, 0.4f)
        val sheet = floatArrayOf(0.32f, 0.72f, 0f, 1f)
    }

    val shapeSm = RoundedCornerShape(Radius.sm)
    val shapeMd = RoundedCornerShape(Radius.md)
    val shapeXs = RoundedCornerShape(Radius.xs)
}

/**
 * Faces (tokens.json type.faces.*.android). Display: Archivo Black, the tokens' Android fallback for the wide black
 * Archivo (no font file is bundled; decision in the lane report). Body: Atkinson Hyperlegible Next, falling back to
 * Atkinson Hyperlegible. Mono: JetBrains Mono. All Google downloadable fonts; until one arrives, the system face shows.
 */
object NeoFonts {
    private val provider = GoogleFont.Provider(
        providerAuthority = "com.google.android.gms.fonts",
        providerPackage = "com.google.android.gms",
        certificates = R.array.com_google_android_gms_fonts_certs,
    )
    private fun font(name: String, weight: FontWeight) = Font(googleFont = GoogleFont(name), fontProvider = provider, weight = weight)

    val display = FontFamily(font("Archivo Black", FontWeight.ExtraBold), font("Archivo", FontWeight.ExtraBold))
    val body = FontFamily(
        font("Atkinson Hyperlegible Next", FontWeight.Normal), font("Atkinson Hyperlegible Next", FontWeight.Medium),
        font("Atkinson Hyperlegible Next", FontWeight.Bold),
        font("Atkinson Hyperlegible", FontWeight.Normal), font("Atkinson Hyperlegible", FontWeight.Bold),
    )
    val mono = FontFamily(font("JetBrains Mono", FontWeight.Medium))
}

/** The type scale (tokens.json type.scale). Titles are sentence case; only [label] is uppercase. */
object NeoType {
    val display = TextStyle(fontFamily = NeoFonts.display, fontSize = 32.sp, lineHeight = 36.sp, fontWeight = FontWeight.ExtraBold, letterSpacing = (-0.01).em)
    val title = TextStyle(fontFamily = NeoFonts.display, fontSize = 22.sp, lineHeight = 28.sp, fontWeight = FontWeight.ExtraBold, letterSpacing = (-0.005).em)
    val heading = TextStyle(fontFamily = NeoFonts.body, fontSize = 17.sp, lineHeight = 22.sp, fontWeight = FontWeight.Bold)
    val body = TextStyle(fontFamily = NeoFonts.body, fontSize = 16.sp, lineHeight = 23.sp, fontWeight = FontWeight.Normal)
    val bodyStrong = body.copy(fontWeight = FontWeight.Bold)
    val message = TextStyle(fontFamily = NeoFonts.body, fontSize = 15.sp, lineHeight = 21.sp, fontWeight = FontWeight.Normal)
    val small = TextStyle(fontFamily = NeoFonts.body, fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.Normal)
    val smallStrong = small.copy(fontWeight = FontWeight.Bold)
    val caption = TextStyle(fontFamily = NeoFonts.body, fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium)
    /** Write the text with .uppercase(). */
    val label = TextStyle(fontFamily = NeoFonts.display, fontSize = 11.sp, lineHeight = 14.sp, fontWeight = FontWeight.ExtraBold, letterSpacing = 0.08.em)
    val mono = TextStyle(fontFamily = NeoFonts.mono, fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium)
}

private fun scheme(c: NeoColors) = (if (c.dark) darkColorScheme() else lightColorScheme()).copy(
    primary = c.accent, onPrimary = c.onAccent, primaryContainer = c.accent, onPrimaryContainer = c.onAccent,
    secondary = c.working, onSecondary = c.onWorking, tertiary = c.switching, onTertiary = c.onSwitching,
    background = c.canvas, onBackground = c.ink, surface = c.surface, onSurface = c.ink,
    surfaceVariant = c.surfaceSunken, onSurfaceVariant = c.inkMuted, surfaceTint = Color.Transparent,
    surfaceContainerLowest = c.surface, surfaceContainerLow = c.surface, surfaceContainer = c.surface,
    surfaceContainerHigh = c.surface, surfaceContainerHighest = c.surface,
    outline = c.border, outlineVariant = c.inkSubtle, error = c.danger, onError = c.onDanger,
    errorContainer = c.danger, onErrorContainer = c.onDanger, scrim = c.scrim,
)

private val Type = Typography().let { t ->
    t.copy(
        displaySmall = NeoType.display, headlineLarge = NeoType.display, headlineMedium = NeoType.title, headlineSmall = NeoType.title,
        titleLarge = NeoType.title, titleMedium = NeoType.heading, titleSmall = NeoType.smallStrong,
        bodyLarge = NeoType.body, bodyMedium = NeoType.small, bodySmall = NeoType.caption,
        labelLarge = NeoType.bodyStrong, labelMedium = NeoType.label, labelSmall = NeoType.label,
    )
}

private val NeoShapes = Shapes(extraSmall = Neo.shapeXs, small = Neo.shapeSm, medium = Neo.shapeMd, large = Neo.shapeMd,
    extraLarge = RoundedCornerShape(Neo.Radius.sheet))

/** Light or dark, following the system. */
@Composable
fun PhoneBridgeTheme(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    val c = if (dark) NeoDark else NeoLight
    CompositionLocalProvider(LocalNeoColors provides c) {
        MaterialTheme(colorScheme = scheme(c), typography = Type, shapes = NeoShapes) {
            CompositionLocalProvider(LocalContentColor provides c.ink, content = content)
        }
    }
}
