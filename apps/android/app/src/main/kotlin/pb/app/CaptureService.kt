package pb.app

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.graphics.Point
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import android.util.Log
import android.view.Display
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import pb.core.Caps
import pb.core.FrameErrorCode
import pb.core.Blank
import pb.core.FrameRequest
import pb.core.FrameResponse
import pb.core.FrameResult
import pb.core.FrameSource
import pb.core.FrameSources
import pb.core.FrameStore
import pb.core.LaunchApp
import pb.core.PhoneHello
import pb.core.PhoneProtocol
import pb.core.Platform
import pb.core.SaveImageErrorCode
import pb.core.SaveImageResult
import pb.core.Screen
import pb.core.ScreenshotName
import pb.core.Shot
import pb.core.TreeRead
import pb.core.TreeSource

/**
 * The phone's foreground service: the socket to the rig ([HubClient]) and the answers to its frame requests.
 *
 * Frames come from the accessibility service's own screenshots on Android 11+ (no screen sharing; the service then
 * runs as type specialUse as soon as the phone is paired and the accessibility service is on). MediaProjection is the
 * fallback, only on Android 10 or with the accessibility service off: then the screen is mirrored into an
 * ImageReader that keeps only the newest image, and the service also has the mediaProjection type. With no source
 * left the service stops and the phone goes offline.
 */
class CaptureService : Service(), PhoneProtocol.Port {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val store = FrameStore<Image>(now = SystemClock::elapsedRealtime, onEvict = { it.close() })
    private val main = Handler(Looper.getMainLooper())
    private lateinit var thread: HandlerThread
    private lateinit var handler: Handler
    @Volatile private var projection: MediaProjection? = null
    private var display: VirtualDisplay? = null
    private var reader: ImageReader? = null
    private var hub: HubClient? = null
    private var size = Point()
    /** Set when the user stopped sharing on purpose, so no "tap to resume" notification. */
    private var userStopped = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        thread = HandlerThread("capture").apply { start() }
        handler = Handler(thread.looper)
        instance = this
        PhoneState.update { it.copy(online = true) }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> { userStopped = true; stopSelf(); return START_NOT_STICKY }
            ACTION_STOP_SHARING -> { userStopped = true; goForeground(); stopProjection(); return START_NOT_STICKY }
            ACTION_RECONNECT -> { restartHub(); return START_NOT_STICKY }
            ACTION_RUN -> {
                // Every startForegroundService must reach startForeground, even when it then stops.
                goForeground()
                if (!hasSource()) { stopSelf(); return START_NOT_STICKY }
                if (hub == null) restartHub()
                return START_NOT_STICKY
            }
        }
        val code = intent?.getIntExtra(EXTRA_CODE, Activity.RESULT_CANCELED) ?: Activity.RESULT_CANCELED
        @Suppress("DEPRECATION")
        val data: Intent? = intent?.getParcelableExtra(EXTRA_DATA)
        if (projection != null || code != Activity.RESULT_OK || data == null) {
            // Already capturing, or no consent: satisfy this startForegroundService call and keep what runs.
            goForeground()
            if (!hasSource()) stopSelf() else if (hub == null) restartHub()
            return START_NOT_STICKY
        }

        // Android 14+: startForeground with the mediaProjection type must come before getMediaProjection.
        goForeground(projecting = true)
        val mpm = getSystemService(MediaProjectionManager::class.java)
        val mp = mpm.getMediaProjection(code, data) ?: run { goForeground(); if (!hasSource()) stopSelf(); return START_NOT_STICKY }
        projection = mp
        userStopped = false
        mp.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
                Log.i(TAG, "projection stopped by the system or user")
                main.post { projectionEnded() }
            }
            override fun onCapturedContentResize(width: Int, height: Int) {
                handler.post { resize(Point(width, height)) }
            }
        }, handler)
        size = realSize()
        startDisplay(mp)
        getSystemService(DisplayManager::class.java).registerDisplayListener(displayListener, handler)
        PhoneState.update { it.copy(capturing = true) }
        getSystemService(NotificationManager::class.java).cancel(NOTIF_STOPPED)
        if (hub == null) restartHub()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        getSystemService(DisplayManager::class.java).unregisterDisplayListener(displayListener)
        hub?.stop()
        display?.release()
        val mp = projection
        projection = null // so the onStop callback that follows has nothing left to do
        mp?.stop()
        store.clear()
        reader?.close()
        scope.cancel()
        thread.quitSafely()
        PhoneState.update { it.copy(online = false, capturing = false, hub = if (it.hub == PhoneState.Hub.REMOVED) it.hub else PhoneState.Hub.OFF) }
        super.onDestroy()
    }

    /** Accessibility screenshots right now (Android 11+ and the service connected). */
    private fun a11yShots() = FrameSources.a11yScreenshots(Build.VERSION.SDK_INT, TreeService.instance != null)

    private fun hasSource() = FrameSources.pick(Build.VERSION.SDK_INT, TreeService.instance != null, projection != null) != null

    /**
     * The service's foreground types: specialUse for the socket on Android 14+, plus mediaProjection only while
     * projecting. Android 10–13 check only the projection type, so the socket alone needs none.
     */
    private fun goForeground(projecting: Boolean = projection != null) {
        val type = when {
            Build.VERSION.SDK_INT >= 34 -> ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE or
                (if (projecting) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION else 0)
            projecting -> ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            else -> 0
        }
        startForeground(NOTIF_ID, notification(projecting), type)
    }

    /** The user stopped sharing: end the projection; keep running when accessibility screenshots remain. */
    private fun stopProjection() {
        val mp = projection ?: run { if (!hasSource()) stopSelf(); return }
        mp.stop() // onStop → projectionEnded
    }

    private fun projectionEnded() {
        if (projection == null) return
        projection = null
        getSystemService(DisplayManager::class.java).unregisterDisplayListener(displayListener)
        display?.release(); display = null
        store.clear()
        reader?.close(); reader = null
        PhoneState.update { it.copy(capturing = false) }
        if (a11yShots()) {
            Log.i(TAG, "sharing ended; frames continue from accessibility screenshots")
            goForeground(projecting = false) // drops the mediaProjection type
        } else {
            if (!userStopped) notifyStopped()
            stopSelf()
        }
    }

    /** The accessibility service came or went. */
    private fun checkSources() {
        if (!hasSource()) { Log.i(TAG, "no frame source left: going offline"); stopSelf() }
    }

    private fun restartHub() {
        hub?.stop()
        hub = null
        val pairing = app.pairing.load() ?: run { PhoneState.update { it.copy(lastError = "not linked") }; return }
        val protocol = PhoneProtocol(this, now = SystemClock::elapsedRealtime, log = { Log.i(TAG, it) })
        hub = HubClient(this, scope, pairing, ::hello, protocol,
            onMoved = { main.post { app.controller.onMoved() } },
            onRemoved = { main.post { app.controller.onRemoved(); stopSelf() } },
        ).also { it.start() }
    }

    private fun hello() = PhoneHello(
        platform = Platform.android,
        appVer = BuildConfig.VERSION_NAME,
        osVer = Build.VERSION.RELEASE,
        screen = realSize().let { Screen(it.x, it.y) },
        // events/saveImage/launch: always on in this app version. tree_req/wait_req answer tree_err no_tree while the
        // accessibility service is off, so the caps don't need to track it.
        caps = Caps(ocr = true, a11y = TreeService.instance != null, findPointer = false, clipboard = true, events = true, saveImage = true,
            launch = true),
    )

    // ---- capture ----

    private fun startDisplay(mp: MediaProjection) {
        val r = newReader(size)
        display = mp.createVirtualDisplay(
            "phonebridge", size.x, size.y, resources.displayMetrics.densityDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, r.surface, null, handler,
        )
    }

    private fun newReader(s: Point): ImageReader {
        // 3 buffers: one held by the store, one being acquired, one free for the producer.
        val r = ImageReader.newInstance(s.x, s.y, PixelFormat.RGBA_8888, 3)
        r.setOnImageAvailableListener({ ir ->
            val img = runCatching { ir.acquireLatestImage() }.getOrNull() ?: return@setOnImageAvailableListener
            store.put(img)
        }, handler)
        reader = r
        return r
    }

    /** Rotation or a capture-size change: rebuild the reader at the new size so frames keep the screen's aspect. */
    private fun resize(s: Point) {
        if (s == size || display == null) return
        Log.i(TAG, "resize $size -> $s")
        size = s
        val old = reader
        val r = newReader(s)
        display?.resize(s.x, s.y, resources.displayMetrics.densityDpi)
        display?.surface = r.surface
        store.clear()
        old?.close()
    }

    private val displayListener = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(displayId: Int) {}
        override fun onDisplayRemoved(displayId: Int) {}
        override fun onDisplayChanged(displayId: Int) {
            if (displayId == Display.DEFAULT_DISPLAY) resize(realSize())
        }
    }

    @Suppress("DEPRECATION")
    private fun realSize(): Point = Point().also {
        getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY).getRealSize(it)
    }

    // ---- PhoneProtocol.Port ----

    override suspend fun frame(req: FrameRequest): FrameResult {
        val t0 = SystemClock.elapsedRealtime()
        val src = FrameSources.pick(Build.VERSION.SDK_INT, TreeService.instance != null, projection != null)
            ?: return FrameResult.Err(FrameErrorCode.not_broadcasting)
        // Event-driven settle when asked for and the accessibility service runs; else the fixed settleMs.
        val settle = if (req.quietMs > 0 && TreeService.instance != null) {
            if (TreeService.activity.awaitQuiet(req.quietMs.toLong(), req.maxSettleMs.toLong())) "quiet" else "max"
        } else "fixed"
        val grab = grab(src, if (settle == "fixed") req.settleMs.toLong() else 0L)
            ?: return FrameResult.Err(if (src == FrameSource.accessibility) FrameErrorCode.internal else FrameErrorCode.not_broadcasting)
        val bitmap = grab.bitmap
        // The tree is read right after the image so both describe the same screen.
        val tree = TreeService.instance
        val snap = if (req.a11y && tree != null) {
            runCatching { tree.snapshot(bitmap.width, bitmap.height) }.onFailure { Log.w(TAG, "a11y", it) }.getOrNull()
        } else null
        val a11y = snap?.nodes
        val fg = snap?.fg ?: tree?.let { runCatching { it.foreground() }.getOrNull() }
        val jpeg = FrameEncoder.encode(bitmap, req.maxSide, req.quality)
        if (jpeg == null) { bitmap.recycle(); return FrameResult.Err(FrameErrorCode.too_large) }
        // Protected content is blacked out (FLAG_SECURE for both sources; screen-share protection only for
        // MediaProjection): say so when the tree shows what's really there.
        val hidden = Blank.hidden(FrameEncoder.lumaStats(jpeg.scaled), a11y?.size ?: 0, fg, packageName)
        val tEnc = SystemClock.elapsedRealtime()
        // OCR at ≥ 1280 px longest side even for small JPEGs: small UI text needs the pixels.
        val ocr = if (req.ocr) ocr(bitmap, jpeg) else emptyList()
        val res = FrameResponse(
            id = req.id, ts = System.currentTimeMillis(), w = jpeg.w, h = jpeg.h,
            jpegB64 = Base64.encodeToString(jpeg.bytes, Base64.NO_WRAP),
            ocr = ocr, a11y = a11y, pointer = null,
            fg = fg, hidden = if (hidden) true else null,
        )
        if (jpeg.scaled !== bitmap) jpeg.scaled.recycle()
        bitmap.recycle()
        val ms = SystemClock.elapsedRealtime() - t0
        Log.i(TAG, "frame ${req.id} src=${grab.source} capture=${grab.ms}ms ${jpeg.w}x${jpeg.h} ${jpeg.bytes.size}B ocr=${ocr.size} " +
            "a11y=${a11y?.size} fg=$fg hidden=$hidden settle=$settle settle+enc=${tEnc - t0}ms ocr=${SystemClock.elapsedRealtime() - tEnc}ms total=${ms}ms")
        PhoneState.update { it.copy(frames = it.frames + 1, lastFrameMs = ms, lastSource = grab.source, lastCaptureMs = grab.ms) }
        return FrameResult.Ok(res)
    }

    private class Grab(val bitmap: Bitmap, val source: FrameSource, val ms: Long)

    /**
     * Waits [settleMs], then captures a software bitmap from [src]. An accessibility screenshot that fails falls back
     * to the projection when one runs. Null when there is nothing to capture.
     */
    private suspend fun grab(src: FrameSource, settleMs: Long): Grab? {
        if (src == FrameSource.accessibility) {
            if (settleMs > 0) delay(settleMs)
            val t = SystemClock.elapsedRealtime()
            when (val shot = TreeService.instance?.screenshot()) {
                is Shot.Ok -> return Grab(shot.value, FrameSource.accessibility, SystemClock.elapsedRealtime() - t)
                else -> Log.w(TAG, "accessibility screenshot failed ($shot)${if (projection != null) "; using screen sharing" else ""}")
            }
            return if (projection != null) fromProjection(0) else null
        }
        return fromProjection(settleMs)
    }

    private suspend fun fromProjection(settleMs: Long): Grab? {
        val t = SystemClock.elapsedRealtime() + settleMs
        val bitmap = store.latest(settleMs) { img, _ -> FrameEncoder.toBitmap(img) } ?: return null
        return Grab(bitmap, FrameSource.projection, SystemClock.elapsedRealtime() - t)
    }

    private fun ocr(src: android.graphics.Bitmap, jpeg: FrameEncoder.Jpeg): List<pb.core.OcrBox> {
        val (w, h) = pb.core.JpegFit.scaledSize(src.width, src.height, maxOf(OCR_MIN_SIDE, maxOf(jpeg.w, jpeg.h)))
        val img = when {
            w == jpeg.w && h == jpeg.h -> jpeg.scaled
            w == src.width && h == src.height -> src
            else -> android.graphics.Bitmap.createScaledBitmap(src, w, h, true)
        }
        return try {
            OcrRunner.run(img)
        } catch (e: Exception) {
            Log.w(TAG, "ocr failed", e); emptyList()
        } finally {
            if (img !== jpeg.scaled && img !== src) img.recycle()
        }
    }

    override fun tree(): TreeSource? {
        val svc = TreeService.instance ?: return null
        return object : TreeSource {
            override val activity = TreeService.activity
            override fun read(): TreeRead {
                val s = realSize()
                val snap = svc.snapshot(s.x, s.y)
                return TreeRead(s.x, s.y, snap.nodes, snap.fg)
            }
        }
    }

    /** The newest full-resolution screen image, as JPEG in Pictures/Screenshots (MediaStore; no permission on API 29+). */
    override suspend fun saveImage(): SaveImageResult {
        val src = FrameSources.pick(Build.VERSION.SDK_INT, TreeService.instance != null, projection != null)
            ?: return SaveImageResult.Err(SaveImageErrorCode.not_broadcasting)
        val grab = grab(src, 0)
            ?: return SaveImageResult.Err(if (src == FrameSource.accessibility) SaveImageErrorCode.internal else SaveImageErrorCode.not_broadcasting)
        val bitmap = grab.bitmap
        Log.i(TAG, "save_image src=${grab.source} capture=${grab.ms}ms")
        return try {
            withContext(Dispatchers.IO) { Gallery.saveJpeg(this@CaptureService, bitmap, ScreenshotName.of(System.currentTimeMillis())) }
                .also { Log.i(TAG, "saved ${bitmap.width}x${bitmap.height} as $it") }
                .let { SaveImageResult.Ok(it) }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "save image failed", e)
            SaveImageResult.Err(SaveImageErrorCode.internal)
        } finally {
            bitmap.recycle()
        }
    }

    override suspend fun launcherApps(): List<LaunchApp> = withContext(Dispatchers.IO) { Launcher.apps(this@CaptureService) }

    override suspend fun startApp(pkg: String): Boolean = withContext(Dispatchers.Main) { Launcher.start(this@CaptureService, pkg) }

    override suspend fun setClipboard(text: String): Boolean = withContext(Dispatchers.Main) {
        runCatching {
            getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("PhoneBridge", text))
        }.onFailure { Log.w(TAG, "clipboard refused", it) }.isSuccess
    }

    // ---- notification ----

    /** Sharing ended without the user asking (the phone locked, or Android stopped it): offer to resume. */
    private fun notifyStopped() {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL_STOPPED, getString(R.string.channel_stopped), NotificationManager.IMPORTANCE_DEFAULT))
        val resume = PendingIntent.getActivity(this, 2, Intent(this, MainActivity::class.java).setAction(ACTION_RESUME_SHARING)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val n = Notification.Builder(this, CHANNEL_STOPPED)
            .setSmallIcon(R.drawable.ic_stat_phonebridge)
            .setColor(getColor(R.color.brand_accent))
            .setContentTitle("Screen sharing stopped")
            .setContentText("Tap to resume, so the website can see the screen again")
            .setContentIntent(resume)
            .setAutoCancel(true)
            .build()
        runCatching { nm.notify(NOTIF_STOPPED, n) }
    }

    private fun notification(projecting: Boolean): Notification {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, getString(R.string.channel_capture), NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val b = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_phonebridge)
            .setColor(getColor(R.color.brand_accent))
            .setContentIntent(open)
            .setOngoing(true)
        if (projecting) {
            val stop = PendingIntent.getService(this, 1, Intent(this, CaptureService::class.java).setAction(ACTION_STOP_SHARING), PendingIntent.FLAG_IMMUTABLE)
            b.setContentTitle("PhoneBridge is sharing your screen")
                .setContentText("The AI sees the screen only while it works on a task")
                .addAction(Notification.Action.Builder(null, "Stop sharing", stop).build())
        } else {
            b.setContentTitle("PhoneBridge is linked to esp-auto")
                .setContentText("The AI sees the screen only while it works on a task")
        }
        return b.build()
    }

    companion object {
        private const val TAG = "CaptureService"
        private const val CHANNEL = "capture"
        private const val NOTIF_ID = 1
        private const val NOTIF_STOPPED = 2
        private const val CHANNEL_STOPPED = "sharing_stopped"
        const val ACTION_RESUME_SHARING = "pb.app.RESUME_SHARING"
        private const val OCR_MIN_SIDE = 1280
        private const val EXTRA_CODE = "code"
        private const val EXTRA_DATA = "data"
        private const val ACTION_STOP = "pb.app.STOP"
        private const val ACTION_STOP_SHARING = "pb.app.STOP_SHARING"
        private const val ACTION_RECONNECT = "pb.app.RECONNECT"
        private const val ACTION_RUN = "pb.app.RUN"

        @Volatile private var instance: CaptureService? = null

        /** Screen sharing consent came back: start (or add) the projection. */
        fun start(ctx: Context, resultCode: Int, data: Intent) {
            ctx.startForegroundService(Intent(ctx, CaptureService::class.java).putExtra(EXTRA_CODE, resultCode).putExtra(EXTRA_DATA, data))
        }

        /** Everything off: the socket too (unpairing). */
        fun stop(ctx: Context) {
            if (instance != null) ctx.startService(Intent(ctx, CaptureService::class.java).setAction(ACTION_STOP))
        }

        /** Ends screen sharing only; the phone stays online when accessibility screenshots remain. */
        fun stopSharing(ctx: Context) {
            if (instance != null) ctx.startService(Intent(ctx, CaptureService::class.java).setAction(ACTION_STOP_SHARING))
        }

        /**
         * Starts the service without screen sharing when it should run: paired, Android 11+, accessibility service on.
         * Safe to call often. Android may refuse a start from the background; the next call from the app retries.
         */
        fun sync(ctx: Context) {
            if (instance != null) return
            val c = ctx.applicationContext
            if (!FrameSources.shouldRun(c.app.pairing.load() != null, Build.VERSION.SDK_INT, TreeService.instance != null, projecting = false)) return
            try {
                c.startForegroundService(Intent(c, CaptureService::class.java).setAction(ACTION_RUN))
            } catch (e: Exception) {
                Log.w(TAG, "couldn't start the phone service now: ${e.message}")
            }
        }

        /** The accessibility service connected or went away. */
        fun sourcesChanged() {
            val s = instance ?: return
            s.main.post { s.checkSources() }
        }

        /** New pairing: reconnect the socket if the service runs, else start it if it can run now. */
        fun reconnect(ctx: Context) {
            if (instance != null) ctx.startService(Intent(ctx, CaptureService::class.java).setAction(ACTION_RECONNECT)) else sync(ctx)
        }
    }
}
