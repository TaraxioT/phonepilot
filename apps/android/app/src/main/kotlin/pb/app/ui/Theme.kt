package pb.app.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/** design/brand/README.md: background #312E81 → #0F172A, phone #FFFFFF, tap #22D3EE, chip #A78BFA. */
object Brand {
    val Indigo = Color(0xFF312E81)
    val Navy = Color(0xFF0F172A)
    val DeepIndigo = Color(0xFF1E1B4B)
    val Cyan = Color(0xFF22D3EE)
    val Violet = Color(0xFFA78BFA)
    val Ok = Color(0xFF34D399)
    val Warn = Color(0xFFFBBF24)
}

private val Scheme = darkColorScheme(
    primary = Brand.Cyan, onPrimary = Brand.Navy,
    primaryContainer = Color(0xFF0E4A5A), onPrimaryContainer = Color(0xFFCFFAFE),
    secondary = Brand.Violet, onSecondary = Brand.DeepIndigo,
    secondaryContainer = Brand.Indigo, onSecondaryContainer = Color(0xFFE0E7FF),
    tertiary = Brand.Violet,
    background = Brand.Navy, onBackground = Color(0xFFE2E8F0),
    surface = Brand.Navy, onSurface = Color(0xFFE2E8F0),
    surfaceVariant = Color(0xFF1E2540), onSurfaceVariant = Color(0xFF9AA6C0),
    surfaceContainerLowest = Color(0xFF0B1122), surfaceContainerLow = Color(0xFF141B33),
    surfaceContainer = Color(0xFF182040), surfaceContainerHigh = Color(0xFF1E2750), surfaceContainerHighest = Color(0xFF242E5C),
    outline = Color(0xFF3A4568), outlineVariant = Color(0xFF283153),
    error = Color(0xFFF87171), onError = Brand.Navy,
)

private val Type = Typography().let { t ->
    t.copy(
        headlineMedium = t.headlineMedium.copy(fontWeight = FontWeight.SemiBold),
        headlineSmall = t.headlineSmall.copy(fontWeight = FontWeight.SemiBold),
        titleMedium = t.titleMedium.copy(fontWeight = FontWeight.SemiBold),
        labelLarge = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
    )
}

/** Dark by default: the brand is a dark indigo/navy palette. */
@Composable
fun PhoneBridgeTheme(content: @Composable () -> Unit) = MaterialTheme(colorScheme = Scheme, typography = Type, content = content)
