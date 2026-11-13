package pb.app

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.Gravity
import android.widget.Button
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import pb.core.PairingException
import pb.core.PairingPayload

class MainActivity : Activity() {
    private lateinit var root: LinearLayout
    private lateinit var status: TextView
    private lateinit var list: LinearLayout
    private lateinit var share: Button
    private val ui = MainScope()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(20), dp(20), dp(20), dp(20)) }
        actionBar?.hide()
        root.addView(header())
        status = TextView(this).apply { textSize = 15f; setPadding(0, dp(8), 0, dp(12)) }
        root.addView(status)
        controls(root)
        root.addView(TextView(this).apply { text = "Setup checklist"; textSize = 18f; typeface = Typeface.DEFAULT_BOLD; setPadding(0, dp(16), 0, dp(4)) })
        list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        root.addView(list)
        val scroll = ScrollView(this).apply { addView(root) }
        scroll.setOnApplyWindowInsetsListener { v, insets ->
            val bars = insets.getInsets(android.view.WindowInsets.Type.systemBars())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom); insets
        }
        setContentView(scroll)
        askRuntimePermissions()
        handlePairingLink(intent)
        ui.launch { RigState.flow.collect { refreshStatus() } }
    }

    override fun onDestroy() {
        ui.cancel()
        super.onDestroy()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handlePairingLink(intent)
    }

    override fun onResume() {
        super.onResume()
        refresh()
    }

    /** Buttons. Kept in one place so later tasks can add rows. */
    /** The app icon and name, in place of the system action bar. */
    private fun header() = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(0, 0, 0, dp(8))
        addView(ImageView(context).apply { setImageResource(R.mipmap.ic_launcher); contentDescription = null },
            LinearLayout.LayoutParams(dp(52), dp(52)))
        addView(LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), 0, 0, 0)
            addView(TextView(context).apply { text = getString(R.string.app_name); textSize = 24f; typeface = Typeface.DEFAULT_BOLD })
            addView(TextView(context).apply { text = getString(R.string.tagline); textSize = 13f; setTextColor(Color.GRAY) })
        })
    }

    private fun controls(parent: LinearLayout) {
        share = button("Start screen sharing") {
            if (RigState.flow.value.capturing) CaptureService.stop(this) else requestCapture()
        }
        parent.addView(share)
        parent.addView(button("Scan pairing QR code") { scanQr() })
        parent.addView(button("Unpair") {
            app.pairing.clear(); onPairingChanged(); refresh()
        })
    }

    private fun refreshStatus() {
        val p = app.pairing.load()
        val s = RigState.flow.value
        status.text = buildString {
            append(if (p == null) "Not paired" else "Rig ${p.rigId}\n${p.origin}")
            append("\nScreen sharing: ").append(if (s.capturing) "on" else "off")
            append("\nHub: ").append(s.hub.name.lowercase())
            if (s.frames > 0) append("\nFrames sent: ${s.frames} (last ${s.lastFrameMs} ms)")
            s.lastError?.let { if (s.hub != RigState.Hub.CONNECTED) append("\nLast error: $it") }
        }
        share.text = if (s.capturing) "Stop screen sharing" else "Start screen sharing"
    }

    internal fun refresh() {
        refreshStatus()
        list.removeAllViews()
        for (item in Checklist.items(this)) list.addView(row(item))
    }

    /** Hook for the capture service to reconnect with new credentials. */
    internal fun onPairingChanged() = CaptureService.reconnect(this)

    /** Each start asks for consent (Android 14+ tokens are single-use). The config preselects the whole screen. */
    private fun requestCapture() {
        if (app.pairing.load() == null) { toast("Pair with a rig first"); return }
        val mpm = getSystemService(MediaProjectionManager::class.java)
        val intent = if (Build.VERSION.SDK_INT >= 34) {
            mpm.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
        } else {
            mpm.createScreenCaptureIntent()
        }
        startActivityForResult(intent, REQ_CAPTURE)
    }

    @Deprecated("Activity result API on a plain Activity")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQ_CAPTURE) return
        if (resultCode == RESULT_OK && data != null) CaptureService.start(this, resultCode, data) else toast("Screen sharing not allowed")
    }

    private fun scanQr() {
        val opts = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
        GmsBarcodeScanning.getClient(this, opts).startScan()
            .addOnSuccessListener { code -> code.rawValue?.let { confirmPairing(it) } }
            .addOnFailureListener { toast("Scanner unavailable: ${it.message}") }
    }

    private fun handlePairingLink(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme != PairingPayload.SCHEME) return
        intent.data = null // don't re-prompt on rotation / recreation
        confirmPairing(data.toString())
    }

    /** A pairing link can come from anywhere (QR, a web page), so the user always confirms the origin. */
    private fun confirmPairing(uri: String) {
        val p = try { PairingPayload.parse(uri, allowLoopbackHttp = BuildConfig.DEBUG) } catch (e: PairingException) { toast("Not a PhoneBridge pairing code: ${e.message}"); return }
        AlertDialog.Builder(this)
            .setTitle("Pair with this rig?")
            .setMessage("Screen frames will be sent to\n\n${p.origin}\n\nRig: ${p.rigId}\n\nOnly continue if you created this rig yourself.")
            .setPositiveButton("Pair") { _, _ -> app.pairing.save(p); onPairingChanged(); refresh(); toast("Paired with ${p.rigId}") }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun askRuntimePermissions() {
        val want = buildList {
            if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
            if (Build.VERSION.SDK_INT >= 31) add(Manifest.permission.BLUETOOTH_CONNECT)
        }.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (want.isNotEmpty()) requestPermissions(want.toTypedArray(), REQ_PERMS)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        refresh()
    }

    private fun row(item: Checklist.Item): View = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(0, dp(8), 0, dp(8))
        val mark = when (item.state) { Checklist.State.OK -> "✅"; Checklist.State.MISSING -> "⬜"; Checklist.State.UNKNOWN -> "❔" }
        addView(TextView(context).apply { text = "$mark  ${item.title}"; textSize = 16f })
        addView(TextView(context).apply { text = item.detail; textSize = 13f; setTextColor(Color.GRAY); setPadding(dp(30), 0, 0, 0) })
        item.action?.let { intent ->
            if (item.state != Checklist.State.OK) setOnClickListener { runCatching { startActivity(intent) }.onFailure { toast("Can't open settings") } }
        }
    }

    internal fun button(label: String, onClick: () -> Unit) = Button(this).apply {
        text = label; isAllCaps = false
        layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)
        setOnClickListener { onClick() }
    }

    internal fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_LONG).show()
    internal fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private companion object {
        const val REQ_PERMS = 1
        const val REQ_CAPTURE = 2
    }
}
