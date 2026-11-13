package pb.app.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import pb.app.setup.Screen
import pb.app.setup.SetupController

@Composable
fun App(c: SetupController, host: Host) {
    val screen by c.screen.collectAsState()
    BackHandler(enabled = screen != Screen.Status && !(screen == Screen.Wizard && !c.store.setupComplete)) { c.back() }
    Surface(Modifier.fillMaxSize(), color = Console.ground, contentColor = Console.ink) {
        AnimatedContent(targetState = screen, label = "screen",
            transitionSpec = { fadeIn(tween(Console.baseMs, easing = Console.easing)) togetherWith fadeOut(tween(Console.fastMs)) }) { sc ->
            when (sc) {
                Screen.Wizard -> WizardScreen(c, host)
                is Screen.Single -> SinglePage(c, host, sc.step)
                Screen.Status -> StatusScreen(c, host)
                Screen.Settings -> SettingsScreen(c, host)
            }
        }
    }
}
