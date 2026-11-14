import PhoneBridgeKit
import SwiftUI
import UIKit

/// The setup Checklist, shown straight after pairing. Every step ticks itself as soon as iOS lets the app see it; the
/// user only acts where iOS insists: pairing the board in Bluetooth settings, turning on AssistiveTouch, and the
/// system broadcast sheet. When everything is ticked the app moves on to the status ("Ready") screen by itself.
struct SetupChecklistView: View {
    @Environment(AppModel.self) private var model
    /// Opened from the status screen (setup already done once): no auto-advance, just a live view of the steps.
    var revisiting = false

    private enum Step: Int, CaseIterable { case paired, board, assistiveTouch, sharing }

    var body: some View {
        let probe = model.probe
        ScrollView {
            VStack(alignment: .leading, spacing: Space.l) {
                header
                Checklist(label: "Steps") {
                    pairedStep
                    boardStep(model.board)
                    assistiveTouchStep(probe)
                    sharingStep(probe)
                }
                if allDone {
                    Card {
                        StatusRow(state: .ok, label: "Ready", value: "Give it tasks on the website.")
                    }
                    .transition(.opacity)
                }
            }
            .padding(Space.screen)
            .animation(Motion.base, value: current)
        }
        .navigationTitle(revisiting ? "Setup" : "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(revisiting ? .visible : .hidden, for: .navigationBar)
        .onAppear { probe.refresh() }
        .task(id: allDone) {
            guard allDone, !revisiting else { return }
            try? await Task.sleep(for: .milliseconds(900))  // let the last tick land
            model.setSetupDone(true)
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: Space.xs) {
            Lamp(state: allDone ? .ok : .working, label: "Setup", value: allDone ? "done" : "\(doneCount) of \(Step.allCases.count)")
            Text(allDone ? "All set" : "Almost there").type(.display).foregroundStyle(.onBoard)
            Text("Each step ticks itself. You only tap where iOS needs you to.")
                .type(.body).foregroundStyle(.onBoard2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.top, revisiting ? 0 : Space.l)
    }

    // MARK: Steps

    private var pairedStep: some View {
        ChecklistStep(phase: .done, title: "Paired with esp-auto",
                      value: model.pairing.map { "\($0.origin.host() ?? $0.origin.absoluteString) · \($0.rigId)" })
    }

    /// Ticks itself when the server sees the board connected to this iPhone as a mouse. When the board is on another
    /// phone, one tap moves it here; when it's here but not connected, the user pairs it once in Bluetooth settings.
    private func boardStep(_ board: BoardStatus) -> some View {
        let probe = model.probe
        let elsewhere = board.holdsBoard == false
        let watching = board.switching || (board.holdsBoard == true && board.link?.boardOnline == true)
        return ChecklistStep(phase: phase(.board, waiting: watching), title: "Board connected over Bluetooth",
                             detail: boardDetail(board), value: board.connected ? "Connected as a mouse" : "Confirmed by you") {
            if board.switching {
                EmptyView()
            } else if elsewhere {
                Button("Use the board on this iPhone") { board.useBoard() }
                    .buttonStyle(.primary)
                    .disabled(board.busy)
            } else {
                HStack(spacing: Space.xs) {
                    Button("Open Settings") { openAppSettings() }.buttonStyle(.inlineSecondary)
                    Button("It's connected") { probe.boardConfirmed = true }.buttonStyle(.inlineSecondary)
                }
            }
        }
    }

    private func boardDetail(_ board: BoardStatus) -> String {
        let pair = "Settings → Bluetooth → tap the board whose name ends in -A. You only do this once."
        if board.switching { return "Switching… the board restarts as a mouse." }
        let refused = board.switchError.map { "\n\($0)" } ?? ""
        guard let link = board.link else {
            return board.error.map { "\(pair)\nCan't check the board right now: \($0)" } ?? pair
        }
        if !link.holdsBoard {
            let other = "The board is on \(link.otherPhoneName ?? "another phone")."
            return link.busy ? "\(other) A task is running on the board. Try when it ends." : other + refused
        }
        if !link.boardOnline { return "The board is offline: check that it has power and Wi-Fi.\n\(pair)" }
        return pair
    }

    private func assistiveTouchStep(_ probe: SetupProbe) -> some View {
        ChecklistStep(phase: phase(.assistiveTouch, waiting: !probe.assistiveConfirmed), title: "AssistiveTouch on",
                      detail: "Settings → Accessibility → Touch → AssistiveTouch. The board's pointer only moves with it on. "
                          + "iOS doesn't always tell apps it's on: if it is, tap It's on.",
                      value: probe.assistiveTouch ? "On" : "Confirmed by you") {
            HStack(spacing: Space.xs) {
                Button("It's on") { probe.assistiveConfirmed = true }.buttonStyle(.inlineFix)
                Button("Open Settings") { openAppSettings() }.buttonStyle(.inlineSecondary)
            }
        }
    }

    private func sharingStep(_ probe: SetupProbe) -> some View {
        let waiting = probe.sharing == .starting
        return ChecklistStep(phase: phase(.sharing, waiting: waiting), title: "Screen sharing on",
                             detail: sharingDetail(probe.sharing), value: "Live") {
            if !waiting { BroadcastButton(title: "Start screen sharing", style: .primary) }
        }
    }

    private func sharingDetail(_ s: SetupProbe.Sharing) -> String {
        switch s {
        case .starting: "Connecting to esp-auto…"
        case .error(let e): "Couldn't reach esp-auto: \(e)"
        default: "Tap below, then Start Broadcast. PhoneBridge only sends a screenshot when the agent asks for one."
        }
    }

    // MARK: State

    private func isDone(_ s: Step) -> Bool {
        let probe = model.probe
        return switch s {
        case .paired: model.pairing != nil
        case .board: model.boardReady
        case .assistiveTouch: probe.assistiveReady
        case .sharing: probe.sharing == .live
        }
    }

    private var current: Step? { Step.allCases.first { !isDone($0) } }
    private var allDone: Bool { current == nil }
    private var doneCount: Int { Step.allCases.filter(isDone).count }

    private func phase(_ s: Step, waiting: Bool) -> ChecklistPhase {
        if isDone(s) { return .done }
        guard s == current else { return .upcoming }
        return waiting ? .waiting : .current
    }

    private func openAppSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
    }
}
