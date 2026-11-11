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
                .onOpenURL { model.pair(with: $0.absoluteString) }
        }
    }
}

@Observable @MainActor
final class AppModel {
    let config = SharedConfig.shared()
    private(set) var pairing: PairingPayload?
    var pairError: String?

    init() {
        pairing = config.pairing
        let native = UIScreen.main.nativeBounds.size
        config.nativeScreen = .init(w: Int(min(native.width, native.height)), h: Int(max(native.width, native.height)))
    }

    func pair(with uri: String) {
        do {
            let p = try PairingPayload.parse(uri)
            try config.save(p)
            pairing = p
            pairError = nil
        } catch let e as PairingPayload.ParseError {
            pairError = switch e {
            case .wrongScheme, .notPairLink: "That is not a PhoneBridge pairing code."
            case .missingField(let f): "The pairing link is missing “\(f)”."
            case .invalidOrigin: "The pairing link has an invalid server address."
            case .insecureOrigin: "The server address must use https."
            }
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
        NavigationStack {
            if model.pairing == nil {
                PairView()
            } else {
                StatusView()
            }
        }
    }
}
