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
import android.os.SystemClock
import android.util.Base64
import android.util.Log
import android.view.Display
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.withContext
import pb.core.Caps
import pb.core.FrameErrorCode
import pb.core.Blank
import pb.core.FrameRequest
import pb.core.FrameResponse
import pb.core.FrameResult
import pb.core.FrameStore
import pb.core.LaunchApp
import pb.core.PhoneHello
import pb.core.PhoneProtocol
import pb.core.Platform
import pb.core.SaveImageErrorCode
import pb.core.SaveImageResult
import pb.core.Screen
import pb.core.ScreenshotName
import pb.core.TreeRead
import pb.core.TreeSource

/**
 * Foreground service (type mediaProjection) that mirrors the screen into an ImageReader, keeps only the
 * newest image, and answers the rig's frame requests over [HubClient]. Runs only while the user has
 * granted screen capture; when the projection stops, the service stops and the phone goes offline.
 */
class CaptureService : Service(), PhoneProtocol.Port {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val store = FrameStore<Image>(now = SystemClock::elapsedRealtime, onEvict = { it.close() })
    private lateinit var thread: HandlerThread
    private lateinit var handler: Handler
    private var projection: MediaProjection? = null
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
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> { userStopped = true; stopSelf(); return START_NOT_STICKY }
            ACTION_RECONNECT -> { restartHub(); return START_NOT_STICKY }
        }
        val code = intent?.getIntExtra(EXTRA_CODE, Activity.RESULT_CANCELED) ?: Activity.RESULT_CANCELED
        @Suppress("DEPRECATION")
        val data: Intent? = intent?.getParcelableExtra(EXTRA_DATA)
        if (projection != null) {
            // Already capturing: satisfy this startForegroundService call and keep the running projection.
            startForeground(NOTIF_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
            return START_NOT_STICKY
        }
        if (code != Activity.RESULT_OK || data == null) { stopSelf(); return START_NOT_STICKY }

        // Android 14+: startForeground with the mediaProjection type must come before getMediaProjection.
        startForeground(NOTIF_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        val mpm = getSystemService(MediaProjectionManager::class.java)
        val mp = mpm.getMediaProjection(code, data) ?: run { stopSelf(); return START_NOT_STICKY }
        projection = mp
        mp.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
                Log.i(TAG, "projection stopped by the system or user")
                if (!userStopped) notifyStopped()
                stopSelf()
            }
            override fun onCapturedContentResize(width: Int, height: Int) {
                handler.post { resize(Point(width, height)) }
            }
        }, handler)
        size = realSize()
        startDisplay(mp)
        getSystemService(DisplayManager::class.java).registerDisplayListener(displayListener, handler)
        RigState.update { it.copy(capturing = true) }
        getSystemService(NotificationManager::class.java).cancel(NOTIF_STOPPED)
        restartHub()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        getSystemService(DisplayManager::class.java).unregisterDisplayListener(displayListener)
        hub?.stop()
        display?.release()
        projection?.stop()
        store.clear()
        reader?.close()
        scope.cancel()
        thread.quitSafely()
        RigState.update { it.copy(capturing = false, hub = RigState.Hub.OFF) }
        super.onDestroy()
    }

    private fun restartHub() {
        hub?.stop()
        val pairing = app.pairing.load() ?: run { RigState.update { it.copy(lastError = "not paired") }; return }
        val protocol = PhoneProtocol(this, now = SystemClock::elapsedRealtime, log = { Log.i(TAG, it) })
        hub = HubClient(this, scope, pairing, ::hello, protocol).also { it.start() }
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
        if (projection == null) return FrameResult.Err(FrameErrorCode.not_broadcasting)
        // Event-driven settle when asked for and the accessibility service runs; else the fixed settleMs.
        val settle = if (req.quietMs > 0 && TreeService.instance != null) {
            if (TreeService.activity.awaitQuiet(req.quietMs.toLong(), req.maxSettleMs.toLong())) "quiet" else "max"
        } else "fixed"
        val copied = store.latest(if (settle == "fixed") req.settleMs.toLong() else 0L) { img, at -> FrameEncoder.toBitmap(img) to at }
            ?: return FrameResult.Err(FrameErrorCode.not_broadcasting)
        val (bitmap, _) = copied
        // The tree is read right after the image so both describe the same screen.
        val tree = TreeService.instance
        val snap = if (req.a11y && tree != null) {
            runCatching { tree.snapshot(bitmap.width, bitmap.height) }.onFailure { Log.w(TAG, "a11y", it) }.getOrNull()
        } else null
        val a11y = snap?.nodes
        val fg = snap?.fg ?: tree?.let { runCatching { it.foreground() }.getOrNull() }
        val jpeg = FrameEncoder.encode(bitmap, req.maxSide, req.quality)
        if (jpeg == null) { bitmap.recycle(); return FrameResult.Err(FrameErrorCode.too_large) }
        // Screen-share protection blacks out some apps (WhatsApp chats): say so when the tree shows what's really there.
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
        Log.i(TAG, "frame ${req.id} ${jpeg.w}x${jpeg.h} ${jpeg.bytes.size}B ocr=${ocr.size} a11y=${a11y?.size} fg=$fg hidden=$hidden settle=$settle " +
            "settle+enc=${tEnc - t0}ms ocr=${SystemClock.elapsedRealtime() - tEnc}ms total=${ms}ms")
        RigState.update { it.copy(frames = it.frames + 1, lastFrameMs = ms) }
        return FrameResult.Ok(res)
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
        if (projection == null) return SaveImageResult.Err(SaveImageErrorCode.not_broadcasting)
        val bitmap = store.latest(0) { img, _ -> FrameEncoder.toBitmap(img) }
            ?: return SaveImageResult.Err(SaveImageErrorCode.not_broadcasting)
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

    private fun notification(): Notification {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, getString(R.string.channel_capture), NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 1, Intent(this, CaptureService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_phonebridge)
            .setColor(getColor(R.color.brand_accent))
            .setContentTitle("PhoneBridge is sharing your screen")
            .setContentText("Frames are sent to your rig only when it asks")
            .setContentIntent(open)
            .addAction(Notification.Action.Builder(null, "Stop", stop).build())
            .setOngoing(true)
            .build()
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
        private const val ACTION_RECONNECT = "pb.app.RECONNECT"

        fun start(ctx: Context, resultCode: Int, data: Intent) {
            ctx.startForegroundService(Intent(ctx, CaptureService::class.java).putExtra(EXTRA_CODE, resultCode).putExtra(EXTRA_DATA, data))
        }

        fun stop(ctx: Context) = ctx.startService(Intent(ctx, CaptureService::class.java).setAction(ACTION_STOP))

        /** New pairing: reconnect the socket if capture is running. */
        fun reconnect(ctx: Context) {
            if (RigState.flow.value.capturing) ctx.startService(Intent(ctx, CaptureService::class.java).setAction(ACTION_RECONNECT))
        }
    }
}
