import PhoneBridgeKit
import SwiftUI
import UIKit

// MARK: - Shared pieces

/// "This phone": linked, the AI can see the screen, AssistiveTouch (needed for the Clicker).
struct ThisPhoneCard: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let probe = model.probe
        Card(label: "This phone") {
            VStack(alignment: .leading, spacing: Space.s4) {
                row(.done, "Linked to Phonepilot", model.status?.me.map { "As \($0.name)" })
                CardRule()
                switch probe.sharing {
                case .live:
                    row(.done, "AI can see the screen", nil)
                    // The computer finds this button by its text in the shared screen (it learns where iOS's sheet puts
                    // Start Sharing from the Stop Sharing button in the same place). Keep the title exactly
                    // "Stop sharing", large and ink on white, and the phrase nowhere else on this screen.
                    BroadcastButton(style: NeoButtonStyle(kind: .secondary)) {
                        Text("Stop sharing").neo(.title)
                    }
                    .padding(.top, Space.s2)
                case .starting:
                    row(.current, "AI can see the screen", "Connecting to Phonepilot…")
                case .error(let e):
                    row(.failed, "AI can see the screen", "Screen sharing stopped (\(e)). Start it again.")
                    BroadcastButton(title: "Show screen to the AI", style: NeoButtonStyle(kind: .primary))
                case .off:
                    row(.needsYou, "Show screen to the AI", "Tap below, then Start Sharing. Phonepilot only sends the screen when the AI asks for it.")
                    BroadcastButton(title: "Show screen to the AI", style: NeoButtonStyle(kind: .primary))
                }
                CardRule()
                if probe.assistiveReady {
                    row(.done, "AssistiveTouch on", nil)
                } else {
                    row(.needsYou, "Turn on AssistiveTouch",
                        "The Phonepilot Keyboard needs it. Settings → Accessibility → Touch → AssistiveTouch → On. Then turn off Always Show Menu so the round button stays hidden.")
                    HStack(spacing: Space.s3) {
                        Button("Open Settings") { Haptics.primary(); SystemSettings.open() }.buttonStyle(.secondarySmall)
                        // iOS doesn't always tell apps that AssistiveTouch is on.
                        Button("It's on") { model.probe.assistiveConfirmed = true }.buttonStyle(.secondarySmall)
                    }
                }
            }
        }
    }

    private func row(_ state: StampState, _ title: String, _ detail: String?) -> some View {
        HStack(alignment: .top, spacing: Space.s4) {
            Stamp(state: state)
            VStack(alignment: .leading, spacing: Space.s1) {
                Text(title).neo(.bodyStrong).foregroundStyle(Neo.ink)
                if let detail { Text(detail).neo(.small).foregroundStyle(Neo.inkMuted).fixedSize(horizontal: false, vertical: true) }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityValue(state.spoken)
    }
}

/// "Clicker": attached and connected / Clicker on <phone> · Use it here / Attach Clicker.
struct ClickerCardView: View {
    @Environment(AppModel.self) private var model
    @Binding var attach: AttachRequest?

    var body: some View {
        let card = model.clickerCard
        Card(label: "Phonepilot Keyboard") {
            VStack(alignment: .leading, spacing: Space.s4) {
                HStack(alignment: .center, spacing: Space.s4) {
                    ClickerGlyph(state: glyph(card), size: Size.glyphCard)
                        .foregroundStyle(card == .none ? Neo.inkSubtle : Neo.ink)
                    VStack(alignment: .leading, spacing: Space.s1) {
                        Text(card.name ?? "No Phonepilot Keyboard").neo(.heading).foregroundStyle(Neo.ink)
                        if card != .none {
                            HStack(spacing: Space.s3) {
                                StatusDot(state: dot(card))
                                Text(card.line).neo(.small).foregroundStyle(Neo.inkMuted).fixedSize(horizontal: false, vertical: true)
                            }
                        } else {
                            Text("Attach a Phonepilot Keyboard so the AI can tap and type on this phone.").neo(.small).foregroundStyle(Neo.inkMuted)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .accessibilityElement(children: .combine)
                if let note = model.status.flatMap(ClickerCard.updateNote) {
                    Text(note).neo(.small).foregroundStyle(Neo.warningText).fixedSize(horizontal: false, vertical: true)
                }
                if let err = model.actionError {
                    Text(err).neo(.small).foregroundStyle(Neo.dangerText).fixedSize(horizontal: false, vertical: true)
                }
                switch card.action {
                case .attach:
                    Button { Haptics.primary(); attach = AttachRequest(entry: .attach) } label: {
                        Label { Text("Attach Phonepilot Keyboard") } icon: { ClickerGlyph(state: .base, size: 20) }
                    }
                    .buttonStyle(.primary)
                case .finish:
                    Button("Finish") { Haptics.primary(); attach = AttachRequest(entry: .finish) }.buttonStyle(.primary)
                case .useHere:
                    Button("Use it here") { Task { await model.useHere() } }
                        .buttonStyle(.primary)
                        .disabled(model.acting)
                case nil:
                    EmptyView()
                }
            }
        }
        .animation(Motion.standard, value: card)
    }

    private func glyph(_ c: ClickerCard) -> ClickerGlyphState {
        switch c.glyph {
        case .none: .none
        case .attached: .attached
        case .elsewhere: .elsewhere
        }
    }

    private func dot(_ c: ClickerCard) -> DotState {
        switch c {
        case .none: .offline
        case .connected: .ready
        case .finishing: .attaching
        case .switching: .switching
        case .elsewhere, .idle: .offline
        case .offline: .error
        }
    }
}

/// "What the AI is doing now", polled every ~2 s while Home is on screen.
struct ActivityCard: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let a = model.activityLine
        Card(label: "The AI") {
            VStack(alignment: .leading, spacing: Space.s3) {
                if a.kind == .idle {
                    Text(a.line).neo(.body).foregroundStyle(Neo.inkMuted)
                } else {
                    if let task = a.task {
                        HStack(alignment: .firstTextBaseline, spacing: Space.s3) {
                            if a.isLive { StatusDot(state: a.kind == .needsYou ? .needsYou : .working) }
                            Text(task).neo(.bodyStrong).foregroundStyle(Neo.ink).lineLimit(2)
                        }
                    }
                    HStack(alignment: .top, spacing: Space.s3) {
                        Stamp(state: stamp(a.kind))
                        Text(a.line).neo(.body).foregroundStyle(Neo.ink).fixedSize(horizontal: false, vertical: true)
                    }
                    if let meta = a.meta { Text(meta).neo(.mono).foregroundStyle(Neo.inkMuted) }
                }
            }
            .accessibilityElement(children: .combine)
        }
        .animation(Motion.standard, value: a)
        .onChange(of: a.kind) { old, new in
            guard old != new else { return }
            if new == .done { Haptics.success() } else if new == .failed { Haptics.failure() }
        }
    }

    private func stamp(_ k: ActivityLine.Kind) -> StampState {
        switch k {
        case .idle: .pending
        case .starting, .working: .current
        case .needsYou: .needsYou
        case .done: .done
        case .failed: .failed
        case .stopped: .skipped
        }
    }
}

// MARK: - Home

struct HomeView: View {
    @Environment(AppModel.self) private var model
    @State private var attach: AttachRequest?
    @State private var promptedFor: String?
    @State private var details = false
    @State private var confirmDetach = false
    @State private var confirmUnlink = false

    var body: some View {
        GeometryReader { geo in
            ScrollView {
                let large = geo.size.width >= 600
                Group {
                    if large {
                        HStack(alignment: .top, spacing: Space.gutterLarge) {
                            VStack(spacing: Space.s5) {
                                if model.status?.bringingMeUp == true { bringingUp }
                                ThisPhoneCard(); ClickerCardView(attach: $attach)
                            }.frame(maxWidth: 560)
                            VStack(spacing: Space.s5) { ActivityCard(); detailsCard }.frame(maxWidth: 560)
                        }
                        .padding(Space.gutterLarge)
                    } else {
                        VStack(spacing: Space.s5) {
                            if let e = model.statusError { offline(e) }
                            if model.status?.bringingMeUp == true { bringingUp }
                            ThisPhoneCard()
                            ClickerCardView(attach: $attach)
                            ActivityCard()
                            detailsCard
                        }
                        .padding(Space.gutter)
                    }
                }
                .frame(maxWidth: .infinity)
            }
            .refreshable { await model.refreshStatus(); await model.refreshActivity() }
        }
        .navigationTitle("Phonepilot")
        .navigationBarTitleDisplayMode(.large)
        .onAppear { model.activityVisible = true }
        .onDisappear { model.activityVisible = false }
        .sheet(item: $attach) { AttachSheet(request: $0) }
        // Attach started from the computer: one prompt to finish attaching here (Bluetooth, and whatever the Clicker lacks).
        .onChange(of: model.clickerCard, initial: true) { _, card in
            guard case .finishing(_, true) = card, let id = model.status?.clicker?.id, promptedFor != id, attach == nil else { return }
            promptedFor = id
            attach = AttachRequest(entry: .finish)
        }
        .confirmationDialog("Detach the Phonepilot Keyboard?", isPresented: $confirmDetach, titleVisibility: .visible) {
            Button("Detach Phonepilot Keyboard", role: .destructive) { Task { await model.detach() } }
        } message: {
            Text("The AI can't tap on this phone until you attach a Phonepilot Keyboard again. The Keyboard stays paired, so that's quick.")
        }
        .confirmationDialog("Unlink this iPhone?", isPresented: $confirmUnlink, titleVisibility: .visible) {
            Button("Unlink", role: .destructive) { model.unlink() }
        } message: {
            Text("Phonepilot stops seeing this iPhone. To use it again, scan a new code from the computer.")
        }
    }

    /// The computer is bringing this iPhone up (waking it, unlocking it, opening PhoneBridge, starting the sharing).
    private var bringingUp: some View {
        HStack(alignment: .top, spacing: Space.s3) {
            StatusDot(state: .working)
            Text("The computer is waking this iPhone…").neo(.small).foregroundStyle(Neo.inkMuted).fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private func offline(_ text: String) -> some View {
        HStack(alignment: .top, spacing: Space.s3) {
            StatusDot(state: .error)
            Text(text).neo(.small).foregroundStyle(Neo.ink).fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var detailsCard: some View {
        Card {
            DisclosureGroup(isExpanded: $details) {
                VStack(alignment: .leading, spacing: Space.s3) {
                    autoShareSwitch
                    CardRule()
                    if let c = model.status?.clicker {
                        detail("Phonepilot Keyboard", c.name)
                        detail("Phonepilot Keyboard version", c.fw ?? "Not seen yet")
                        if let fw = c.fw, !fwAtLeast(fw, ClickerFirmware.features) {
                            Text("Update the Phonepilot Keyboard to \(ClickerFirmware.features)").neo(.small).foregroundStyle(Neo.warningText)
                        }
                    }
                    if let p = model.pairing { detail("Phonepilot", p.origin.host() ?? p.origin.absoluteString) }
                    detail("App version", Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "–")
                    NavigationLink { SetupView(revisiting: true).neoScreen() } label: { Text("Setup steps") }
                        .buttonStyle(.secondary)
                    if model.status?.clicker != nil {
                        Button("Detach Phonepilot Keyboard") { confirmDetach = true }.buttonStyle(.secondary).disabled(model.acting)
                    }
                    Button("Unlink this iPhone") { confirmUnlink = true }.buttonStyle(.danger)
                }
                .padding(.top, Space.s4)
            } label: {
                Text("Details").neo(.heading).foregroundStyle(Neo.ink)
            }
            .tint(Neo.ink)
        }
    }

    /// On by default: PhoneBridge brings up iOS's Start Sharing screen whenever it opens with sharing off, so the
    /// Clicker can start sharing on an iPhone nobody is holding.
    private var autoShareSwitch: some View {
        @Bindable var model = model
        return VStack(alignment: .leading, spacing: Space.s2) {
            Toggle(isOn: $model.autoShare) {
                VStack(alignment: .leading, spacing: Space.s1) {
                    Text("Start sharing when Phonepilot opens").neo(.bodyStrong).foregroundStyle(Neo.ink)
                    Text("The Start Sharing screen comes up by itself, so the Phonepilot Keyboard can show the screen to the AI while you're away.")
                        .neo(.small).foregroundStyle(Neo.inkMuted).fixedSize(horizontal: false, vertical: true)
                }
            }
            .tint(Neo.accent)
            Text("For an iPhone left at home: keep it on the charger and set Settings → Display & Brightness → Auto-Lock to Never.")
                .neo(.small).foregroundStyle(Neo.inkMuted).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func detail(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label).neo(.small).foregroundStyle(Neo.inkMuted)
            Spacer()
            Text(value).neo(.smallStrong).foregroundStyle(Neo.ink).textSelection(.enabled)
        }
        .frame(minHeight: 32)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Setup (straight after linking)

/// Linked → screen → AssistiveTouch → Clicker, each ticking itself as soon as iOS (or Phonepilot) can see it. Moves on
/// to Home by itself when everything is done; "Later" goes there at once.
struct SetupView: View {
    @Environment(AppModel.self) private var model
    var revisiting = false
    @State private var attach: AttachRequest?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Space.s7) {
                VStack(alignment: .leading, spacing: Space.s3) {
                    Text(model.setupComplete ? "All set" : "Set up this iPhone").neo(.title).foregroundStyle(Neo.ink)
                    Text("Each step ticks by itself. You only tap where iOS needs you to. The computer shows every step too.")
                        .neo(.body).foregroundStyle(Neo.inkMuted).fixedSize(horizontal: false, vertical: true)
                }
                StepList(steps: steps) { step in action(for: step) }
            }
            .padding(Space.gutter)
            .frame(maxWidth: 560)
            .frame(maxWidth: .infinity)
        }
        .navigationTitle(revisiting ? "Setup steps" : "Phonepilot")
        .navigationBarTitleDisplayMode(revisiting ? .inline : .large)
        .safeAreaInset(edge: .bottom) {
            if !revisiting {
                Group {
                    if model.setupComplete {
                        Button("Done") { Haptics.success(); model.setSetupSeen(true) }.buttonStyle(.primary)
                    } else {
                        Button("Later") { model.setSetupSeen(true) }.buttonStyle(.ghost)
                    }
                }
                .padding(.horizontal, Space.gutter)
                .padding(.vertical, Space.s3)
                .frame(maxWidth: .infinity)
                .background {
                    Neo.canvas.ignoresSafeArea(edges: .bottom)
                        .overlay(alignment: .top) { Rectangle().fill(Neo.border).frame(height: Border.thin) }
                }
            }
        }
        .sheet(item: $attach) { AttachSheet(request: $0) }
        .task(id: model.setupComplete) {
            guard model.setupComplete, !revisiting else { return }
            try? await Task.sleep(for: .milliseconds(900))  // let the last stamp land
            model.setSetupSeen(true)
        }
    }

    private var steps: [StepRow] {
        let probe = model.probe
        let card = model.clickerCard
        let screen: StampState = switch probe.sharing {
        case .live: .done
        case .starting: .current
        case .error: .failed
        case .off: .needsYou
        }
        let screenDetail: String? = switch probe.sharing {
        case .live: nil
        case .starting: "Connecting to Phonepilot…"
        case .error: "Screen sharing stopped. Start it again."
        case .off: "Tap below, then Start Sharing. Phonepilot only sends the screen when the AI asks for it."
        }
        let clicker: StampState = model.clickerConnected ? .done : .needsYou
        return [
            StepRow(id: "linked", title: "Linked to Phonepilot", detail: model.status?.me.map { "Linked as \($0.name)" }, state: .done),
            StepRow(id: "screen", title: "AI can see the screen", detail: screenDetail, state: screen),
            StepRow(id: "permissions", title: "AssistiveTouch on",
                    detail: probe.assistiveReady ? nil
                        : "The Phonepilot Keyboard needs it. Settings → Accessibility → Touch → AssistiveTouch → On. Then turn off Always Show Menu so the round button stays hidden.",
                    state: probe.assistiveReady ? .done : .needsYou),
            StepRow(id: "clicker", title: "Phonepilot Keyboard attached",
                    detail: model.clickerConnected ? card.name : (card == .none ? "Attach a Phonepilot Keyboard so the AI can tap and type on this phone." : card.line),
                    state: clicker),
        ]
    }

    @ViewBuilder private func action(for step: StepRow) -> some View {
        if step.state != .done {
            switch step.id {
            case "screen" where step.state != .current:
                BroadcastButton(title: "Show screen to the AI", style: NeoButtonStyle(kind: .primary)).padding(.top, Space.s2)
            case "permissions":
                HStack(spacing: Space.s3) {
                    Button("Open Settings") { Haptics.primary(); SystemSettings.open() }.buttonStyle(.secondarySmall)
                    Button("It's on") { model.probe.assistiveConfirmed = true }.buttonStyle(.secondarySmall)
                }
                .padding(.top, Space.s2)
            case "clicker":
                switch model.clickerCard.action {
                case .attach: Button("Attach Phonepilot Keyboard") { Haptics.primary(); attach = AttachRequest(entry: .attach) }.buttonStyle(.primary)
                case .finish: Button("Finish") { Haptics.primary(); attach = AttachRequest(entry: .finish) }.buttonStyle(.primary)
                case .useHere: Button("Use it here") { Task { await model.useHere() } }.buttonStyle(.primary).disabled(model.acting)
                case nil: EmptyView()
                }
            default:
                EmptyView()
            }
        }
    }
}
