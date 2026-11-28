package pb.app

import android.app.AlertDialog
import android.bluetooth.BluetoothAdapter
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
import pb.app.setup.PhoneController
import pb.app.setup.Permissions
import pb.app.ui.App
import pb.app.ui.Host
import pb.app.ui.PhoneBridgeTheme
import pb.app.ui.TouchProbe
import pb.core.PairingException
import pb.core.PairingPayload
import pb.core.PairingTrust

/** PhoneBridge's one activity: link, set up, attach the Clicker, and show what the AI is doing. Tasks are given on the computer. */
class MainActivity : ComponentActivity(), Host {
    private val c get() = app.controller

    /** The rest of the current "Allow" press; null when no chain is running. */
    private var chain: ArrayDeque<Ask>? = null
    private var appInfoAfterChain = false

    private val permissionLauncher = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        // Denied for good (no rationale any more): the only way left is App info.
        val blocked = result.filterValues { !it }.keys.any { !shouldShowRequestPermissionRationale(it) }
        c.refresh()
        if (chain != null) { appInfoAfterChain = appInfoAfterChain || blocked; nextAsk(); return@registerForActivityResult }
        if (blocked) openAppInfo()
    }

    /** A settings page from the chain: when the user comes back, re-check and ask the next one. */
    private val settingsLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        c.refresh()
        nextAsk()
    }

    private val captureLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val data = r.data
        if (r.resultCode == RESULT_OK && data != null) CaptureService.start(this, r.resultCode, data) else toast("Screen sharing didn't start. Try again.")
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        // Edge to edge; bar icons follow the light or dark theme.
        enableEdgeToEdge(SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT), SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT))
        super.onCreate(savedInstanceState)
        setContent { PhoneBridgeTheme { App(c, this) } }
        handleIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        c.refresh()
        // Linked with the accessibility service on (Android 11+): online without screen sharing.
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
        intent.data = null // don't link again on recreation
        link(data.toString())
    }

    /**
     * A link from our own server (the built-in one, or the one this phone is linked to) links at once, whichever way it
     * came (App Link, phonebridge://, the scanner): only that server mints a token that works. Any other origin asks
     * first, since the screen goes wherever the phone is linked.
     */
    private fun link(uri: String) {
        val p = try { PairingPayload.parse(uri, allowLoopbackHttp = BuildConfig.DEBUG) } catch (e: PairingException) {
            toast("That isn't a Phonepilot code. On the computer, choose Add phone and scan the new code."); return
        }
        val current = app.pairing.load()
        when (PairingTrust.decide(p, PhoneController.DEFAULT_WEBSITE, current)) {
            PairingTrust.Decision.ALREADY_LINKED -> toast("This phone is already linked")
            PairingTrust.Decision.LINK -> linkNow(p, current)
            PairingTrust.Decision.CONFIRM -> AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                .setTitle("Link this phone to ${Uri.parse(p.origin).host ?: p.origin}?")
                .setMessage(buildString {
                    append("The AI there will see this phone's screen.")
                    if (current != null) append("\n\nThis replaces the link to ${Uri.parse(current.origin).host ?: current.origin}.")
                    append("\n\nOnly continue if it's your own Phonepilot.")
                })
                .setPositiveButton("Link") { _, _ -> linkNow(p, current) }
                .setNegativeButton("Cancel", null)
                .show()
        }
    }

    private fun linkNow(p: PairingPayload, previous: PairingPayload?) {
        c.linkWith(p)
        toast(if (previous != null) "Linked again" else "Linked to Phonepilot")
    }

    // ---- Host ----

    override fun allowPermissions() {
        if (chain != null) return
        chain = ArrayDeque(c.permissionChain())
        appInfoAfterChain = false
        nextAsk()
    }

    private fun nextAsk() {
        val q = chain ?: return
        when (val a = q.removeFirstOrNull()) {
            null -> {
                chain = null
                c.permissionsAsked()
                if (appInfoAfterChain && !Permissions.requiredGranted(this)) openAppInfo()
            }
            is Ask.Runtime -> permissionLauncher.launch(a.perms.toTypedArray())
            is Ask.Screen -> if (launchFirst(a.intents)) a.onOpened?.invoke() else nextAsk()
        }
    }

    private fun launchFirst(intents: List<Intent>): Boolean = intents.any {
        try { settingsLauncher.launch(it); true } catch (e: ActivityNotFoundException) { false } catch (e: SecurityException) { false }
    }

    override fun openScreenAccess() {
        if (c.needsScreenSharing) { startSharing(); return }
        val ok = Permissions.accessibilityIntents(this).any {
            try { startActivity(it); true } catch (e: ActivityNotFoundException) { false } catch (e: SecurityException) { false }
        }
        if (!ok) toast("Open Settings → Accessibility → Phonepilot and turn it on")
    }

    /** Each start asks for consent (Android 14+ tokens are single-use). The config preselects the whole screen. */
    private fun startSharing() {
        if (app.pairing.load() == null) { toast("Link this phone first"); return }
        val mpm = getSystemService(MediaProjectionManager::class.java)
        captureLauncher.launch(if (Build.VERSION.SDK_INT >= 34) mpm.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay()) else mpm.createScreenCaptureIntent())
    }

    override fun scanCode() {
        val opts = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
        GmsBarcodeScanning.getClient(this, opts).startScan()
            .addOnSuccessListener { code -> code.rawValue?.let { link(it) } }
            .addOnFailureListener { toast("The scanner isn't available. Use the phone's camera app instead.") }
    }

    override fun open(intent: Intent): Boolean = try { startActivity(intent); true } catch (e: ActivityNotFoundException) {
        toast("This phone doesn't have that settings screen"); false
    } catch (e: SecurityException) { toast("Android didn't let Phonepilot open that screen"); false }

    override fun openUrl(url: String) { open(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }

    override fun enableBluetooth() {
        @Suppress("DEPRECATION")
        if (!open(Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE))) open(Intent(android.provider.Settings.ACTION_BLUETOOTH_SETTINGS))
    }

    override fun openAppInfo() {
        toast("Allow Nearby devices and Notifications under Permissions")
        open(Permissions.appDetails(this))
    }

    private fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_LONG).show()
}
