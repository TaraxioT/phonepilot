import SwiftUI
import UIKit
import PhoneBridgeKit

@main
struct PhoneBridgeApp: App {
    @State private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .onOpenURL { model.propose($0.absoluteString) }
        }
    }
}

@Observable @MainActor
final class AppModel {
    let config = SharedConfig.shared()
    private(set) var pairing: PairingPayload?
    /// A parsed pairing waiting for the user's OK. Links can come from any web page, and pairing decides
    /// where screen frames go, so nothing is saved without confirmation.
    var pending: PairingPayload?
    var pairError: String?

    init() {
        pairing = config.pairing
        let native = UIScreen.main.nativeBounds.size
        config.nativeScreen = .init(w: Int(min(native.width, native.height)), h: Int(max(native.width, native.height)))
    }

    func propose(_ uri: String) {
        do {
            pending = try PairingPayload.parse(uri)
            pairError = nil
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
        do {
            try config.save(p)
            pairing = p
        } catch {
            pairError = "Could not save the pairing: \(error)"
        }
    }

    func unpair() {
        try? config.clear()
        pairing = nil
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        NavigationStack {
            if model.pairing == nil {
                PairView()
            } else {
                StatusView()
            }
        }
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
