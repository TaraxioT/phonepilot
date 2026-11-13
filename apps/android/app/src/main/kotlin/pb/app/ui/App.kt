package pb.app.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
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
    val step by c.step.collectAsState()
    BackHandler(enabled = screen != Screen.Status && !(screen == Screen.Wizard && !c.store.setupComplete && step.ordinal == 0)) { c.back() }
    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        AnimatedContent(targetState = screen to step, transitionSpec = { fadeIn() togetherWith fadeOut() }, label = "screen") { (sc, st) ->
            when (sc) {
                Screen.Wizard -> StepPage(c, host, st, single = false)
                is Screen.Single -> StepPage(c, host, sc.step, single = true)
                Screen.Status -> StatusScreen(c, host)
                Screen.Settings -> SettingsScreen(c, host)
            }
        }
    }
}
