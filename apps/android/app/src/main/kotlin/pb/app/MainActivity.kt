package pb.app

import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.MotionEvent
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import pb.app.setup.Ask
import pb.app.setup.Permissions
import pb.app.setup.Screen
import pb.app.setup.SetupController
import pb.app.ui.App
import pb.app.ui.Host
import pb.app.ui.PhoneBridgeTheme
import pb.app.ui.TouchProbe
import pb.core.PairingException
import pb.core.PairingPayload

/** Setup only: the checklist and the status screen. Tasks are given on the website. */
class MainActivity : ComponentActivity(), Host {
    private val setup get() = app.setup

    /** The rest of the current "Allow" press (Host.allowPermissions); null when no chain is running. */
    private var chain: ArrayDeque<Ask>? = null
    private var appInfoAfterChain = false

    private val permissionLauncher = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        // Denied for good (no rationale any more): the only way left is App info.
        val blocked = result.filterValues { !it }.keys.any { !shouldShowRequestPermissionRationale(it) }
        setup.onPermissionsChanged()
        if (chain != null) { appInfoAfterChain = appInfoAfterChain || blocked; nextAsk(); return@registerForActivityResult }
        if (blocked) { toast("Allow it in App info → Permissions"); open(Permissions.appDetails(this)) }
    }

    /** A settings page from the chain: when the user comes back, re-check and ask the next one. */
    private val settingsLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        setup.onPermissionsChanged()
        nextAsk()
    }

    private val captureLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val data = r.data
        if (r.resultCode == RESULT_OK && data != null) CaptureService.start(this, r.resultCode, data) else toast("Screen sharing wasn't started")
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        // Dark only: light system-bar icons on the navy ground, drawn edge to edge.
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) setup.onLaunch()
        setContent { PhoneBridgeTheme { App(setup, this) } }
        handleIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        setup.refresh()
        // Paired with the accessibility service on (Android 11+): online without screen sharing.
        CaptureService.sync(this)
    }

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (ev.actionMasked == MotionEvent.ACTION_DOWN) TouchProbe.emit(TouchProbe.Touch(ev.rawX, ev.rawY, ev.device?.name, ev.eventTime))
        return super.dispatchTouchEvent(ev)
    }

    private fun handleIntent(intent: Intent?) {
        if (intent?.action == CaptureService.ACTION_RESUME_SHARING) { intent.action = null; startSharing(); return }
        val data = intent?.data ?: return
        val appLink = data.scheme == "https" && data.host.equals(BuildConfig.WEBSITE_HOST, ignoreCase = true) && data.path?.startsWith(PairingPayload.PATH) == true
        if (!appLink && data.scheme != PairingPayload.SCHEME) return
        intent.data = null // don't pair again on recreation
        pair(data.toString())
    }

    // ---- Host ----

    override fun requestPermissions(perms: List<String>) = permissionLauncher.launch(perms.toTypedArray())

    override fun allowPermissions() {
        if (chain != null) return
        chain = ArrayDeque(setup.permissionChain())
        appInfoAfterChain = false
        nextAsk()
    }

    private fun nextAsk() {
        val q = chain ?: return
        when (val a = q.removeFirstOrNull()) {
            null -> {
                chain = null
                setup.permissionsAsked()
                if (appInfoAfterChain && !Permissions.requiredGranted(this)) { toast("Allow Nearby devices and Notifications in App info → Permissions"); open(Permissions.appDetails(this)) }
            }
            is Ask.Runtime -> permissionLauncher.launch(a.perms.toTypedArray())
            is Ask.Screen -> if (launchFirst(a.intents)) a.onOpened?.invoke() else nextAsk()
        }
    }

    private fun launchFirst(intents: List<Intent>): Boolean = intents.any {
        try { settingsLauncher.launch(it); true } catch (e: ActivityNotFoundException) { false } catch (e: SecurityException) { false }
    }

    override fun open(intent: Intent): Boolean = try { startActivity(intent); true } catch (e: ActivityNotFoundException) {
        toast("This phone doesn't have that settings screen"); false
    } catch (e: SecurityException) { toast("Android didn't let PhoneBridge open that screen"); false }

    override fun openAny(intents: List<Intent>): Boolean {
        val ok = intents.any { try { startActivity(it); true } catch (e: ActivityNotFoundException) { false } catch (e: SecurityException) { false } }
        if (!ok) toast("This phone doesn't have that settings screen")
        return ok
    }

    /** Each start asks for consent (Android 14+ tokens are single-use). The config preselects the whole screen. */
    override fun startSharing() {
        if (app.pairing.load() == null) { toast("Connect to your server first"); return }
        val mpm = getSystemService(MediaProjectionManager::class.java)
        captureLauncher.launch(if (Build.VERSION.SDK_INT >= 34) mpm.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay()) else mpm.createScreenCaptureIntent())
    }

    override fun stopSharing() { CaptureService.stopSharing(this) }

    override fun scanQr() {
        val opts = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
        GmsBarcodeScanning.getClient(this, opts).startScan()
            .addOnSuccessListener { code -> code.rawValue?.let { pair(it) } }
            .addOnFailureListener { toast("The code scanner isn't available: ${it.message}") }
    }

    override fun openUrl(url: String) { open(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }

    override fun shareUrl(url: String) {
        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "Give my phone tasks at $url")
        open(Intent.createChooser(send, "Share the PhoneBridge website"))
    }

    override fun unpairServer() {
        CaptureService.stop(this)
        app.pairing.clear()
        setup.refresh()
    }

    override fun realScreenSize(): Pair<Int, Int> {
        if (Build.VERSION.SDK_INT >= 30) {
            val b = windowManager.maximumWindowMetrics.bounds
            return b.width() to b.height()
        }
        val p = android.graphics.Point()
        @Suppress("DEPRECATION") windowManager.defaultDisplay.getRealSize(p)
        return p.x to p.y
    }

    /**
     * A pairing link from the built-in website (SetupController.DEFAULT_WEBSITE) pairs at once: that origin is ours,
     * and its App Link is verified. Any other origin, or a link that would move this phone to a different rig, asks
     * the user to confirm first, since frames of the screen go wherever the phone is paired.
     */
    private fun pair(uri: String) {
        val p = try { PairingPayload.parse(uri, allowLoopbackHttp = BuildConfig.DEBUG) } catch (e: PairingException) {
            toast("That isn't a PhoneBridge pairing code (${e.message})"); return
        }
        val current = app.pairing.load()
        if (current == p) { toast("Already connected to ${p.rigId}"); return }
        val switching = current != null && (current.origin != p.origin || current.rigId != p.rigId)
        if (p.isFrom(SetupController.DEFAULT_WEBSITE) && !switching) { save(p); return }
        AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
            .setTitle(if (switching) "Switch to another rig?" else "Connect to this server?")
            .setMessage(buildString {
                append("Screen frames will be sent to\n\n${p.origin}\n\nRig: ${p.rigId}")
                if (switching) append("\n\nThis replaces ${current.rigId} on ${current.origin}.")
                append("\n\nOnly continue if this is your own server.")
            })
            .setPositiveButton("Connect") { _, _ -> save(p) }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun save(p: PairingPayload) {
        app.pairing.save(p)
        CaptureService.reconnect(this)
        setup.refresh()
        setup.checkServer()
        if (setup.screen.value is Screen.Single) setup.openStatus()
        if (setup.store.setupComplete) toast("Connected to ${p.rigId}")
    }

    private fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_LONG).show()
}
