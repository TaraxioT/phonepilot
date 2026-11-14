import SwiftUI
import UIKit
import PhoneBridgeKit

@main
struct PhoneBridgeApp: App {
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                // phonebridge://pair?… (custom scheme), and Universal Links when SwiftUI routes them here.
                .onOpenURL { model.open($0.absoluteString) }
                // https://esp-auto.mathew.workers.dev/pair#r=…&t=… opened from the Camera app or Safari.
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    if let url = activity.webpageURL { model.open(url.absoluteString) }
                }
                .onChange(of: scenePhase, initial: true) { _, phase in
                    if phase == .active { model.probe.start(); model.board.start() } else { model.probe.stop(); model.board.stop() }
                }
        }
    }
}

@Observable @MainActor
final class AppModel {
    let config = SharedConfig.shared()
    let probe: SetupProbe
    /// Which phone holds the board and whether it's connected here, polled from the server.
    let board: BoardStatus
    private(set) var pairing: PairingPayload? {
        didSet { board.pairing = pairing }
    }
    /// A parsed pairing waiting for the user's OK. Only https links from a known origin (the app's own Associated
    /// Domain) pair at once; anything else decides where screen frames go, so nothing is saved without confirmation.
    var pending: PairingPayload?
    var pairError: String?
    /// The checklist finished once for this pairing; from then on the app opens on the status screen.
    private(set) var setupDone: Bool

    @ObservationIgnored private var lastOpened: (uri: String, at: Date)?
    static let setupDoneKey = "setup.done"

    #if DEBUG
    /// Debug builds also accept `http://localhost` / `http://127.0.0.1` origins (wrangler dev).
    static let allowInsecureLoopback = true
    #else
    static let allowInsecureLoopback = false
    #endif

    init() {
        probe = SetupProbe(defaults: config.defaults)
        let saved = config.pairing
        board = BoardStatus(pairing: saved)
        pairing = saved
        setupDone = config.defaults.bool(forKey: Self.setupDoneKey)
        let native = UIScreen.main.nativeBounds.size
        config.nativeScreen = .init(w: Int(min(native.width, native.height)), h: Int(max(native.width, native.height)))
    }

    /// A pairing link from the camera (Universal Link), the in-app scanner, the paste box or the custom scheme.
    func open(_ uri: String) {
        // The same link can arrive through both onOpenURL and onContinueUserActivity.
        if let last = lastOpened, last.uri == uri, Date().timeIntervalSince(last.at) < 3 { return }
        lastOpened = (uri, Date())
        do {
            let link = try PairingLink.parse(uri, allowInsecureLoopback: Self.allowInsecureLoopback)
            pairError = nil
            if link.payload == pairing { pending = nil; return }
            if link.isTrusted() {
                pending = nil
                save(link.payload)
            } else {
                pending = link.payload
            }
        } catch let e as PairingPayload.ParseError {
            pairError = switch e {
            case .wrongScheme, .notPairLink: "That is not a PhoneBridge pairing code."
            case .missingField(let f): "The pairing link is missing “\(f)”."
            case .invalidOrigin: "The pairing link has an invalid server address."
            case .insecureOrigin: "The server address must use https."
            }
        } catch {
            pairError = "\(error)"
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
            // A new rig (or server) means a new board: run the checklist again. A fresh token for the same rig doesn't.
            if pairing?.origin != p.origin || pairing?.rigId != p.rigId { setSetupDone(false); probe.resetBoard() }
            pairing = p
        } catch {
            pairError = "Could not save the pairing: \(error)"
        }
    }

    func unpair() {
        try? config.clear()
        pairing = nil
        setSetupDone(false)
        probe.resetBoard()
    }

    /// The board step is done: the server sees the board connected to this iPhone as a mouse, or the user confirmed it
    /// by hand and the server doesn't say the board is on another phone.
    var boardReady: Bool { board.connected || (probe.boardConfirmed && board.holdsBoard != false) }

    func setSetupDone(_ done: Bool) {
        setupDone = done
        config.defaults.set(done, forKey: Self.setupDoneKey)
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        NavigationStack {
            Group {
                if model.pairing == nil {
                    PairView()
                } else if !model.setupDone {
                    SetupChecklistView()
                } else {
                    StatusView()
                }
            }
            .transition(.opacity)
            .boardScreen()
        }
        .animation(Motion.base, value: model.pairing == nil)
        .animation(Motion.base, value: model.setupDone)
        .boardScreen()
        .alert("Pair with this server?", isPresented: Binding(get: { model.pending != nil }, set: { if !$0 { model.pending = nil } }),
               presenting: model.pending) { _ in
            Button("Pair") { model.confirmPending() }
            Button("Cancel", role: .cancel) { model.pending = nil }
        } message: { p in
            Text("Screen frames will be sent to \(p.origin.host() ?? p.origin.absoluteString) (rig \(p.rigId))."
                 + (model.pairing == nil ? "" : " This replaces the current pairing."))
        }
    }
}
