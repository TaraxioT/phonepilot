import CoreMedia
import PhoneBridgeKit
import ReplayKit

/// Broadcast Upload Extension: keeps the newest screen buffer and answers the DeviceHub's `frame_req` over WSS.
/// Memory budget is ~50 MB: one buffer, one encoder (VideoToolbox, no Core Image), one request at a time.
final class SampleHandler: RPBroadcastSampleHandler {
    private let store = FrameStore<ScreenBuffer>()
    private var hub: HubClient?
    private var stats: BroadcastStatsWriter?
    private var sampler: DispatchSourceTimer?
    private var pairing: PairingPayload?
    private let startOnce = NSLock()

    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        let config = SharedConfig.shared()
        let stats = BroadcastStatsWriter(defaults: config.defaults, logURL: Self.metricsURL())
        self.stats = stats
        stats.started()
        guard let pairing = config.pairing else {
            stats.error("not linked")
            finishBroadcastWithError(NSError(domain: "PhoneBridge", code: 1, userInfo: [
                NSLocalizedFailureReasonErrorKey: "Open Phonepilot and link this iPhone first.",
            ]))
            return
        }

        self.pairing = pairing

        let timer = DispatchSource.makeTimerSource(queue: .global(qos: .utility))
        timer.schedule(deadline: .now() + 5, repeating: 5)
        timer.setEventHandler { stats.sample() }
        timer.resume()
        sampler = timer
    }

    override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {
        guard sampleBufferType == .video, let pixels = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let raw = (CMGetAttachment(sampleBuffer, key: RPVideoSampleOrientationKey as CFString, attachmentModeOut: nil) as? NSNumber)?.uint32Value
        store.put(ScreenBuffer(pixels, orientation: raw.flatMap(CGImagePropertyOrientation.init(rawValue:)) ?? .up))
        startHubOnce(screen: (CVPixelBufferGetWidth(pixels), CVPixelBufferGetHeight(pixels)))
    }

    /// Connects once the first buffer tells us the screen size (portrait: short side is w).
    private func startHubOnce(screen: (Int, Int)) {
        startOnce.withLock {
            guard hub == nil, let pairing, let stats else { return }
            stats.note("first_buffer", detail: "\(screen.0)x\(screen.1)")
            let server = FrameServer(store: store, ocr: { try OcrRunner.run($0) })
            server.onFrame = { stats.frameServed($0) }
            let hello = Self.hello(screen: SharedConfig.shared().nativeScreen
                ?? .init(w: min(screen.0, screen.1), h: max(screen.0, screen.1)))
            let hub = HubClient(pairing: pairing, hello: hello) { await server.handle($0) }
            let finish = UncheckedBox(self)
            hub.onState = { state in
                stats.state(state)
                // 4004: this phone was removed from the account. Tell the app, and stop sharing.
                if state == .removed { finish.value?.removed() }
            }
            self.hub = hub
            hub.start()
        }
    }

    private func removed() {
        SharedConfig.shared().removed = true
        finishBroadcastWithError(NSError(domain: "PhoneBridge", code: 4004, userInfo: [
            NSLocalizedFailureReasonErrorKey: AppApiError.removedMessage,
        ]))
    }

    override func broadcastFinished() {
        sampler?.cancel()
        startOnce.withLock { hub?.stop() }
        store.clear()
        stats?.flush()
    }

    private static func hello(screen: PhoneHello.Screen) -> PhoneHello {
        let v = ProcessInfo.processInfo.operatingSystemVersion
        return PhoneHello(
            platform: .ios,
            appVer: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0",
            osVer: v.patchVersion == 0 ? "\(v.majorVersion).\(v.minorVersion)" : "\(v.majorVersion).\(v.minorVersion).\(v.patchVersion)",
            screen: screen,
            caps: .init(ocr: true, a11y: false, findPointer: false, clipboard: false))
    }

    /// Debug builds log a CSV per broadcast into the App Group container (`metrics/`), read back for spike S3.
    private static func metricsURL() -> URL? {
        #if DEBUG
        let stamp = ISO8601DateFormatter().string(from: Date()).replacingOccurrences(of: ":", with: "")
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: SharedConfig.appGroup)?
            .appendingPathComponent("metrics/broadcast-\(stamp).csv")
        #else
        return nil
        #endif
    }
}

/// ReplayKit's handler isn't Sendable; the socket's state callback only calls its thread-safe `finishBroadcastWithError`.
private final class UncheckedBox<T: AnyObject>: @unchecked Sendable {
    weak var value: T?
    init(_ value: T) { self.value = value }
}
