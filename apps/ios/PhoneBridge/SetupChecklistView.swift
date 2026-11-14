import CoreBluetooth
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
                    boardStep(probe)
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
        .onChange(of: current, initial: true) { _, step in
            // Ask for Bluetooth only when the board step comes up, so the permission prompt makes sense.
            if step == .board { probe.watchBoard() }
        }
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

    private func boardStep(_ probe: SetupProbe) -> some View {
        ChecklistStep(phase: phase(.board, waiting: probe.bluetooth == .poweredOn), title: "Board connected over Bluetooth",
                      detail: boardDetail(probe), value: probe.boardName ?? "Confirmed by you") {
            HStack(spacing: Space.xs) {
                if probe.bluetooth == .unauthorized {
                    Button("Allow Bluetooth") { openAppSettings() }.buttonStyle(.inlineFix)
                }
                Button("It's connected") { probe.boardConfirmed = true }
                    .buttonStyle(probe.bluetooth == .unauthorized ? .inlineSecondary : .inlineFix)
            }
        }
    }

    private func boardDetail(_ probe: SetupProbe) -> String {
        let how = "Settings → Bluetooth → tap the board (its name ends in -A)."
        return switch probe.bluetooth {
        case .unauthorized: "\(how) PhoneBridge can tick this itself if you allow Bluetooth."
        case .poweredOff: "Turn Bluetooth on, then \(how)"
        case .poweredOn: "\(how) This ticks itself once the board is connected."
        default: how
        }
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
        case .board: probe.boardReady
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
