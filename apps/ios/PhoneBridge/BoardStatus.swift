import PhoneBridgeKit
import SwiftUI

/// Which phone holds the board, and whether it is connected to this iPhone, from `GET /app/status` every 3 s while the
/// app is in the foreground. iOS hides HID devices from apps, so the server's view of the board is the only reliable one.
@Observable @MainActor
final class BoardStatus {
    /// nil until the first answer (or after the pairing changed).
    private(set) var link: BoardLink?
    /// Why the last poll failed; cleared by the next good one.
    private(set) var error: String?
    /// After "Use the board on this iPhone": the board restarts as a mouse, which takes a few seconds.
    private(set) var switching = false
    /// Why the last switch was refused (busy during a run, …).
    private(set) var switchError: String?

    var pairing: PairingPayload? {
        didSet {
            guard pairing != oldValue else { return }
            link = nil; error = nil; switching = false; switchError = nil
            if loop != nil { stop(); start() }
        }
    }

    var holdsBoard: Bool? { link?.holdsBoard }
    var connected: Bool { link?.connected ?? false }
    var otherPhoneName: String? { link?.otherPhoneName }
    var busy: Bool { link?.busy ?? false }

    @ObservationIgnored private var loop: Task<Void, Never>?
    @ObservationIgnored private var switchTask: Task<Void, Never>?
    static let pollEvery: Duration = .seconds(3)
    /// How long "Switching…" shows at most; the board usually reconnects well within this.
    static let switchWindow: Duration = .seconds(12)

    init(pairing: PairingPayload?) { self.pairing = pairing }

    func start() {
        guard loop == nil else { return }
        loop = Task { [weak self] in
            while !Task.isCancelled {
                await self?.poll()
                try? await Task.sleep(for: Self.pollEvery)
            }
        }
    }

    func stop() {
        loop?.cancel()
        loop = nil
    }

    func poll() async {
        guard let p = pairing else { return }
        do {
            let s = try await AppApiClient(pairing: p).status()
            guard p == pairing else { return }
            apply(s)
            error = nil
        } catch {
            guard p == pairing else { return }
            self.error = error.message
        }
    }

    /// `POST /app/use-board`: makes this iPhone the board's active phone.
    func useBoard() {
        guard let p = pairing, switchTask == nil else { return }
        switchError = nil
        switching = true
        switchTask = Task { [weak self] in
            do throws(AppApiError) {
                let s = try await AppApiClient(pairing: p).useBoard()
                self?.apply(s)
                try? await Task.sleep(for: Self.switchWindow)
            } catch {
                self?.switchError = error.message
            }
            self?.switching = false
            self?.switchTask = nil
        }
    }

    private func apply(_ s: RigStatus) {
        let next = BoardLink(s)
        if next != link { link = next }
        // The board came back as this iPhone's mouse: the switch is over.
        if next.connected, switching { switching = false }
        if next.holdsBoard { switchError = nil }
    }
}
