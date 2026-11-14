import PhoneBridgeKit
import SwiftUI
import UIKit

@main
struct PhoneBridgeApp: App {
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                // phonebridge://pair?… ("Open in PhoneBridge" on the /pair page), and Universal Links when iOS routes them.
                .onOpenURL { model.open($0.absoluteString) }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    if let url = activity.webpageURL { model.open(url.absoluteString) }
                }
                .onChange(of: scenePhase, initial: true) { _, phase in model.setActive(phase == .active) }
        }
    }
}

/// The phone's link to esp-auto and everything the screens read: the stored link, `/app/status` and `/app/activity`
/// polled while the app is on screen, what iOS lets the app see (AssistiveTouch, the broadcast), and setup reports.
@Observable @MainActor
final class AppModel {
    let config = SharedConfig.shared()
    let probe: SetupProbe
    private(set) var pairing: PairingPayload?
    /// A link to a server this phone doesn't know yet, waiting for the person's OK.
    var pending: PairingPayload?
    var pairError: String?
    /// The server said this phone is gone (4004 on the screen socket, or the token refused).
    private(set) var removed: Bool
    /// The setup screen was finished (or skipped) once for this link; from then on the app opens on Home.
    private(set) var setupSeen: Bool

    private(set) var status: RigStatus?
    private(set) var statusError: String?
    private(set) var activity: AppActivity?
    /// Home is on screen: poll the AI's activity every ~2 s.
    var activityVisible = false
    /// "Use it here" / "Detach" in flight, and why the last one failed.
    private(set) var acting = false
    var actionError: String?

    @ObservationIgnored private var lastOpened: (uri: String, at: Date)?
    @ObservationIgnored private var statusLoop: Task<Void, Never>?
    @ObservationIgnored private var activityLoop: Task<Void, Never>?
    @ObservationIgnored private var reportLoop: Task<Void, Never>?
    @ObservationIgnored private var reports: SetupReportQueue?
    @ObservationIgnored private var sharingWasLive = false
    static let setupSeenKey = "setup.seen"

    #if DEBUG
    /// Debug builds also accept `http://localhost` / `http://127.0.0.1` origins (wrangler dev).
    static let allowInsecureLoopback = true
    #else
    static let allowInsecureLoopback = false
    #endif

    init() {
        probe = SetupProbe(defaults: config.defaults)
        pairing = config.pairing
        removed = config.removed
        setupSeen = config.defaults.bool(forKey: Self.setupSeenKey)
        let native = UIScreen.main.nativeBounds.size
        config.nativeScreen = .init(w: Int(min(native.width, native.height)), h: Int(max(native.width, native.height)))
        makeReporter()
    }

    var api: AppApiClient? { pairing.map { AppApiClient(pairing: $0) } }
    var linked: Bool { pairing != nil && !removed }
    var clickerCard: ClickerCard { status.map(ClickerCard.init) ?? .none }

    // MARK: Linking

    /// A link from the camera (via /pair → Open in PhoneBridge), the in-app scanner or the paste box.
    func open(_ uri: String) {
        // The same link can arrive through both onOpenURL and onContinueUserActivity.
        if let last = lastOpened, last.uri == uri, Date().timeIntervalSince(last.at) < 3 { return }
        lastOpened = (uri, Date())
        do {
            let link = try PairingLink.parse(uri, allowInsecureLoopback: Self.allowInsecureLoopback)
            pairError = nil
            if link.payload.isSameLink(as: pairing) && !removed { pending = nil; return }
            if link.linksWithoutConfirm(linkedOrigin: pairing?.origin) {
                pending = nil
                save(link.payload)
            } else {
                pending = link.payload
            }
        } catch let e as PairingPayload.ParseError {
            pairError = switch e {
            case .wrongScheme, .notPairLink: "That isn't a PhoneBridge code. Scan the code on the computer's Add phone screen."
            case .missingField: "That link is incomplete. Make a new code on the computer: Add phone."
            case .invalidOrigin: "That link is broken. Make a new code on the computer: Add phone."
            case .insecureOrigin: "That link isn't secure (it must start with https). Make a new code on the computer."
            }
        } catch {
            pairError = "That link didn't work. Make a new code on the computer: Add phone."
        }
    }

    func confirmPending() {
        guard let p = pending else { return }
        pending = nil
        save(p)
    }

    private func save(_ p: PairingPayload) {
        do {
            try config.save(p)
            let newPhone = !p.isSameLink(as: pairing)
            pairing = p
            removed = false
            status = nil; activity = nil; statusError = nil
            if newPhone { setSetupSeen(false) }
            makeReporter()
            reports?.post(.linked, .done)
            Haptics.success()
            restartLoops()
        } catch {
            pairError = "This iPhone couldn't save the link. Try again."
        }
    }

    func unlink() {
        try? config.clear()
        pairing = nil
        removed = false
        status = nil; activity = nil
        setSetupSeen(false)
        makeReporter()
        restartLoops()
    }

    private func markRemoved() {
        guard !removed else { return }
        removed = true
        config.removed = true
        status = nil; activity = nil
    }

    func setSetupSeen(_ seen: Bool) {
        setupSeen = seen
        config.defaults.set(seen, forKey: Self.setupSeenKey)
    }

    // MARK: Polling

    private var active = false

    func setActive(_ on: Bool) {
        active = on
        if on { probe.start() } else { probe.stop() }
        restartLoops()
    }

    private func restartLoops() {
        statusLoop?.cancel(); activityLoop?.cancel(); reportLoop?.cancel()
        statusLoop = nil; activityLoop = nil; reportLoop = nil
        guard active, linked else { return }
        statusLoop = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refreshStatus()
                try? await Task.sleep(for: .seconds(3))
            }
        }
        activityLoop = Task { [weak self] in
            while !Task.isCancelled {
                if self?.activityVisible == true { await self?.refreshActivity() }
                try? await Task.sleep(for: .seconds(2))
            }
        }
        reportLoop = Task { [weak self] in
            while !Task.isCancelled {
                self?.syncReports()
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }

    func refreshStatus() async {
        if config.removed { markRemoved(); return }
        guard let api, let p = pairing else { return }
        do {
            let s = try await api.status()
            guard p == pairing else { return }
            status = s
            statusError = nil
            if p.phoneId == nil, let you = s.you {
                config.savePhoneId(you)
                pairing = config.pairing
            }
        } catch {
            guard p == pairing else { return }
            Log.api.error("status (poll) failed: code=\(error.code, privacy: .public) status=\(error.status ?? 0) detail=\(error.detail ?? "", privacy: .public)")
            if error.isRemoved { markRemoved() } else { statusError = error.message }
        }
    }

    func refreshActivity() async {
        guard let api else { return }
        if let a = try? await api.activity() { activity = a }
    }

    var activityLine: ActivityLine {
        ActivityLine(activity ?? AppActivity(run: nil), now: Int64(Date().timeIntervalSince1970 * 1000))
    }

    // MARK: Clicker actions

    func useHere() async {
        await act { api throws(AppApiError) in try await api.useClicker() }
        if actionError == nil { Haptics.selection() }
    }

    func detach() async {
        await act { api throws(AppApiError) in try await api.detach() }
    }

    private func act(_ op: (AppApiClient) async throws(AppApiError) -> RigStatus) async {
        guard let api, !acting else { return }
        acting = true
        actionError = nil
        do {
            status = try await op(api)
        } catch {
            if error.isRemoved { markRemoved() } else { actionError = error.message; Haptics.failure() }
        }
        acting = false
    }

    // MARK: Setup reports (pushed live to the computer's Add phone sheet)

    /// Hands one report to the server's queue; reports keep the order they were made in.
    func report(_ step: SetupStep, _ state: SetupStepState, _ detail: String?) {
        guard let reports else {
            if step.isClickerStep { Log.setup.error("not linked: \(SetupReport(step, state, detail: detail).logLine, privacy: .public) not sent") }
            return
        }
        reports.post(step, state, detail: detail)
    }

    /// Waits until every report made so far was sent (or given up on).
    func flushReports() async {
        await reports?.flush()
    }

    private func makeReporter() {
        guard let p = pairing else {
            reports = nil
            Log.setup.notice("no link: setup reports off")
            return
        }
        let api = AppApiClient(pairing: p)
        reports = SetupReportQueue(SetupProgressReporter { r throws(AppApiError) in try await api.setupProgress(r) })
        Log.setup.notice("setup reports to \(p.origin.absoluteString, privacy: .public) as phone \(p.phoneId ?? "unknown yet", privacy: .public)")
        sharingWasLive = false
    }

    /// The phone-side steps, from what iOS lets the app see.
    private func syncReports() {
        guard linked else { return }
        let name = status?.me?.name
        report(.linked, .done, name.map { "Linked as \($0)" })
        switch probe.sharing {
        case .live:
            sharingWasLive = true
            report(.screen, .done, nil)
        case .starting:
            report(.screen, .active, nil)
        case .error:
            report(.screen, .failed, "Screen sharing stopped. Start it again.")
        case .off:
            if sharingWasLive { report(.screen, .failed, "Screen sharing stopped. Start it again.") }
        }
        report(.permissions, probe.assistiveReady ? .done : .active, probe.assistiveReady ? "AssistiveTouch on" : nil)
        if setupComplete { report(.ready, .done, nil) }
    }

    /// Screen visible to the AI, AssistiveTouch on, and the Clicker connected to this iPhone.
    var setupComplete: Bool {
        probe.sharing == .live && probe.assistiveReady && clickerConnected
    }

    var clickerConnected: Bool {
        if case .connected = clickerCard { true } else { false }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        NavigationStack {
            Group {
                if !model.linked {
                    PairView()
                } else if !model.setupSeen {
                    SetupView()
                } else {
                    HomeView()
                }
            }
            .transition(.opacity)
            .neoScreen()
        }
        .animation(Motion.standard, value: model.linked)
        .animation(Motion.standard, value: model.setupSeen)
        .neoScreen()
        .alert("Link this iPhone to a different esp-auto?", isPresented: Binding(get: { model.pending != nil }, set: { if !$0 { model.pending = nil } }),
               presenting: model.pending) { _ in
            Button("Link") { model.confirmPending() }
            Button("Cancel", role: .cancel) { model.pending = nil }
        } message: { p in
            Text("\(p.origin.host() ?? p.origin.absoluteString) will see this iPhone's screen when its AI works here. Only continue if it's your own esp-auto."
                 + (model.pairing == nil ? "" : " This replaces the current link."))
        }
    }
}
