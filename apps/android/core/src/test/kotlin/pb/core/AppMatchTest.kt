package pb.core

import org.junit.Assert.assertEquals
import org.junit.Test

class AppMatchTest {
    private val apps = listOf(
        LaunchApp("WhatsApp", "com.whatsapp"),
        LaunchApp("WhatsApp Business", "com.whatsapp.w4b"),
        LaunchApp("Google Maps", "com.google.android.apps.maps"),
        LaunchApp("Maps Lite", "com.example.mapslite"),
        LaunchApp("Clock", "com.android.deskclock"),
        LaunchApp("Camera", "com.android.camera"),
        LaunchApp("Camera", "com.vivo.camera"),
        LaunchApp("Settings", "com.android.settings"),
        LaunchApp("Snapseed", "com.niksoftware.snapseed"),
        LaunchApp("Photos", "com.google.android.apps.photos"),
    )

    private fun found(name: String) = (AppMatch.match(name, apps) as AppMatchResult.Found).app.pkg
    private fun ambiguous(name: String) = (AppMatch.match(name, apps) as AppMatchResult.Ambiguous).candidates.map { it.pkg }

    @Test fun packageNameWins() {
        assertEquals("com.whatsapp.w4b", found("com.whatsapp.w4b"))
        assertEquals("com.android.settings", found(" com.android.settings "))
    }

    @Test fun exactLabelBeatsPrefix() {
        assertEquals("com.whatsapp", found("WhatsApp"))
        assertEquals("com.whatsapp", found("  whatsapp "))
        assertEquals("com.whatsapp.w4b", found("whatsapp   business"))
    }

    @Test fun prefixThenWordStartThenContains() {
        assertEquals("com.android.deskclock", found("clo"))
        assertEquals("com.example.mapslite", found("maps")) // prefix "Maps Lite" beats word-start "Google Maps"
        assertEquals("com.google.android.apps.maps", found("goo"))
        assertEquals("com.google.android.apps.photos", found("hotos")) // contains, nothing better
        assertEquals("com.niksoftware.snapseed", found("seed")) // contains only
    }

    @Test fun wordStartPreferredOverPlainContains() {
        val list = listOf(LaunchApp("Notepad", "a.pad"), LaunchApp("My Pad", "b.pad"))
        assertEquals("b.pad", (AppMatch.match("pad", list) as AppMatchResult.Found).app.pkg)
    }

    @Test fun equallyGoodMatchesAreAmbiguous() {
        assertEquals(listOf("com.whatsapp", "com.whatsapp.w4b"), ambiguous("whats"))
        assertEquals(listOf("com.android.camera", "com.vivo.camera"), ambiguous("camera"))
    }

    @Test fun ambiguousCapsAtEight() {
        val many = List(12) { LaunchApp("Game $it", "g.$it") }
        val c = (AppMatch.match("game", many) as AppMatchResult.Ambiguous).candidates
        assertEquals(8, c.size)
    }

    @Test fun onePackageWithSeveralEntriesCountsOnce() {
        val list = listOf(LaunchApp("Google", "com.google.app"), LaunchApp("Google Lens", "com.google.app"))
        assertEquals(AppMatchResult.Found(LaunchApp("Google", "com.google.app")), AppMatch.match("google", list))
    }

    @Test fun invisibleCharactersAndOddSpacesIgnored() {
        val list = listOf(LaunchApp("Play Store​", "com.android.vending"))
        assertEquals("com.android.vending", (AppMatch.match("play store", list) as AppMatchResult.Found).app.pkg)
    }

    @Test fun nothingMatches() {
        assertEquals(AppMatchResult.NotFound, AppMatch.match("Telegram", apps))
        assertEquals(AppMatchResult.NotFound, AppMatch.match("   ", apps))
        assertEquals(AppMatchResult.NotFound, AppMatch.match("x", emptyList()))
    }
}
