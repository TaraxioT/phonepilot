package pb.app

import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.MotionEvent
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import pb.app.setup.Permissions
import pb.app.ui.App
import pb.app.ui.Host
import pb.app.ui.PhoneBridgeTheme
import pb.app.ui.TouchProbe
import pb.core.PairingException
import pb.core.PairingPayload

/** Setup only: the wizard and the status screen. Tasks are given on the website. */
class MainActivity : ComponentActivity(), Host {
    private val setup get() = app.setup

    private val permissionLauncher = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        // Denied for good (no rationale any more): the only way left is App info.
        val blocked = result.filterValues { !it }.keys.any { !shouldShowRequestPermissionRationale(it) }
        if (blocked) { toast("Allow it in App info → Permissions"); open(Permissions.appDetails(this)) }
        setup.onPermissionsChanged()
    }

    private val captureLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val data = r.data
        if (r.resultCode == RESULT_OK && data != null) CaptureService.start(this, r.resultCode, data) else toast("Screen sharing wasn't started")
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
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
    }

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (ev.actionMasked == MotionEvent.ACTION_DOWN) TouchProbe.emit(TouchProbe.Touch(ev.rawX, ev.rawY, ev.device?.name, ev.eventTime))
        return super.dispatchTouchEvent(ev)
    }

    private fun handleIntent(intent: Intent?) {
        if (intent?.action == CaptureService.ACTION_RESUME_SHARING) { intent.action = null; startSharing(); return }
        val data = intent?.data ?: return
        if (data.scheme != PairingPayload.SCHEME) return
        intent.data = null // don't re-prompt on recreation
        confirmPairing(data.toString())
    }

    // ---- Host ----

    override fun requestPermissions(perms: List<String>) = permissionLauncher.launch(perms.toTypedArray())

    override fun open(intent: Intent): Boolean = try { startActivity(intent); true } catch (e: ActivityNotFoundException) {
        toast("This phone doesn't have that settings screen"); false
    } catch (e: SecurityException) { toast("Android didn't let PhoneBridge open that screen"); false }

    /** Each start asks for consent (Android 14+ tokens are single-use). The config preselects the whole screen. */
    override fun startSharing() {
        if (app.pairing.load() == null) { toast("Connect to your server first"); return }
        val mpm = getSystemService(MediaProjectionManager::class.java)
        captureLauncher.launch(if (Build.VERSION.SDK_INT >= 34) mpm.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay()) else mpm.createScreenCaptureIntent())
    }

    override fun stopSharing() { CaptureService.stop(this) }

    override fun scanQr() {
        val opts = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
        GmsBarcodeScanning.getClient(this, opts).startScan()
            .addOnSuccessListener { code -> code.rawValue?.let { confirmPairing(it) } }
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
        val b = windowManager.maximumWindowMetrics.bounds
        return b.width() to b.height()
    }

    /** A pairing link can come from anywhere (QR, a web page), so the user always confirms the origin. */
    private fun confirmPairing(uri: String) {
        val p = try { PairingPayload.parse(uri, allowLoopbackHttp = BuildConfig.DEBUG) } catch (e: PairingException) {
            toast("That isn't a PhoneBridge pairing code (${e.message})"); return
        }
        AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
            .setTitle("Connect to this server?")
            .setMessage("Screen frames will be sent to\n\n${p.origin}\n\nRig: ${p.rigId}\n\nOnly continue if this is your own server.")
            .setPositiveButton("Connect") { _, _ -> app.pairing.save(p); CaptureService.reconnect(this); setup.refresh(); setup.checkServer(); toast("Connected to ${p.rigId}") }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_LONG).show()
}
