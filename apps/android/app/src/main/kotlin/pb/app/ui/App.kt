package pb.app.ui

import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import pb.app.setup.PhoneController
import pb.app.setup.Route

/**
 * The app's one window. Link → Setup → Home swap in place; Attach is pushed over Home (x 100% → 0, 280 ms) and
 * popped with predictive back: the page follows the gesture (scales to 0.95, shifts 8) and leaves when it commits.
 * Reduced motion: a 120 ms crossfade, no following.
 */
@Composable
fun App(c: PhoneController, host: Host) {
    val route by c.route.collectAsState()
    val still = reducedMotion()
    val colors = Neo.colors
    var backProgress by remember { mutableFloatStateOf(0f) }

    PredictiveBackHandler(enabled = route == Route.ATTACH) { events ->
        try {
            events.collect { e -> if (!still) backProgress = e.progress }
            c.leaveAttach()
        } catch (e: CancellationException) {
            throw e
        } finally {
            backProgress = 0f
        }
    }

    Box(Modifier.fillMaxSize().background(colors.canvas)) {
        AnimatedContent(targetState = route, label = "route", transitionSpec = {
            val push = targetState == Route.ATTACH
            val pop = initialState == Route.ATTACH
            when {
                still -> fadeIn(tween(Neo.Motion.fast)) togetherWith fadeOut(tween(Neo.Motion.fast))
                push -> slideInHorizontally(tween(Neo.Motion.pagePush, easing = EaseStandard)) { it } togetherWith
                    (slideOutHorizontally(tween(Neo.Motion.pagePush, easing = EaseStandard)) { -it / 4 } + fadeOut(tween(Neo.Motion.pagePush), 0.92f))
                pop -> (slideInHorizontally(tween(Neo.Motion.pagePop, easing = EaseStandard)) { -it / 4 } + fadeIn(tween(Neo.Motion.pagePop), 0.92f)) togetherWith
                    slideOutHorizontally(tween(Neo.Motion.pagePop, easing = EaseStandard)) { it }
                else -> fadeIn(tween(Neo.Motion.base)) togetherWith fadeOut(tween(Neo.Motion.fast))
            }
        }) { r ->
            val page = Modifier.fillMaxSize().background(colors.canvas)
            when (r) {
                Route.LINK -> LinkScreen(c, host, page)
                Route.SETUP -> SetupScreen(c, host, page)
                Route.HOME -> HomeScreen(c, host, page)
                Route.ATTACH -> AttachScreen(c, host, page.graphicsLayer {
                    val s = 1f - 0.05f * backProgress
                    scaleX = s; scaleY = s
                    translationX = 8.dp.toPx() * backProgress
                })
            }
        }
    }
}
