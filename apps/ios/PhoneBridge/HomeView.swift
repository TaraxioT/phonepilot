import PhoneBridgeKit
import SwiftUI
import UIKit

// Home is the Loop (LoopView.swift): no scroll of cards. The ring says whether the AI can use this iPhone and where
// the loop is broken; three lines say the same in words; one card below says the one thing that matters now (the next
// step, the AI's task, a question, a break); "Stop sharing" sits at the bottom while the screen is shared. Everything
// else lives in Details (the button top right). Setup straight after linking is this same screen, closing the loop
// one arc at a time.

/// The one card under the ring, in priority order: what the screen is about right now.
private enum Panel: Equatable {
    case unreachable(String)
    case working
    case needsYou
    case shareScreen
    case shareFailed
    case shareStarting
    case keyboardOffline
    case assistiveTouch
    case keyboard
    case ready

    var mood: LoopMood {
        switch self {
        case .unreachable: .unreachable
        case .working: .working
        case .needsYou: .needsYou
        case .shareFailed, .keyboardOffline: .broken
        case .ready: .ready
        case .shareScreen, .shareStarting, .assistiveTouch, .keyboard: .setup
        }
    }

    /// Changes only when a different card shows, so cards swap with a transition and not on every poll.
    var key: String {
        switch self {
        case .unreachable: "unreachable"
        default: String(describing: self)
        }
    }
}

struct HomeView: View {
    @Environment(AppModel.self) private var model
    /// Straight after linking (`SetupView`): "Later" instead of Details, and it moves on by itself once the loop closes.
    var firstRun = false
    @State private var attach: AttachRequest?
    @State private var promptedFor: String?
    @State private var showDetails = false
    @State private var cheers = 0

    var body: some View {
        let panel = panel
        GeometryReader { geo in
            let ringSize = min(geo.size.width - 2 * Space.gutter - 56, geo.size.height * 0.42, 340)
            ScrollView {
                VStack(spacing: Space.s5) {
                    topBar
                    LoopRing(links: links, mood: panel.mood, word: word(panel), sub: sub(panel), keyboardLabel: keyboardLabel, size: ringSize)
                        .padding(.top, Space.s2)
                    LoopLinkList(rows: linkRows)
                        .padding(.horizontal, Space.s2)
                    Spacer(minLength: Space.s2)
                    VStack(spacing: Space.s4) {
                        card(panel)
                            .id(panel.key)
                            .transition(.asymmetric(insertion: .move(edge: .bottom).combined(with: .opacity), removal: .opacity))
                        if model.probe.sharing == .live { stopSharing }
                    }
                }
                .padding(.horizontal, Space.gutter)
                .padding(.bottom, Space.s4)
                .frame(maxWidth: 560)
                .frame(maxWidth: .infinity, minHeight: geo.size.height)
                .animation(Motion.insert, value: panel.key)
                .animation(Motion.standard, value: model.probe.sharing == .live)
            }
            .scrollBounceBehavior(.basedOnSize)
            .refreshable { await model.refreshStatus(); await model.refreshActivity() }
        }
        .background { wash(panel).ignoresSafeArea() }
        .overlay { ConfettiBurst(trigger: cheers).ignoresSafeArea() }
        .navigationTitle("Phonepilot")
        .toolbar(.hidden, for: .navigationBar)
        .onAppear { model.activityVisible = true }
        .onDisappear { model.activityVisible = false }
        .sheet(item: $attach) { AttachSheet(request: $0) }
        .sheet(isPresented: $showDetails) { DetailsSheet() }
        // Attach started from the computer: one prompt to finish attaching here (Bluetooth, and whatever the Clicker lacks).
        .onChange(of: model.clickerCard, initial: true) { _, card in
            guard case .finishing(_, true) = card, let id = model.status?.clicker?.id, promptedFor != id, attach == nil else { return }
            promptedFor = id
            attach = AttachRequest(entry: .finish)
        }
        // The loop closing is worth a moment: the last arc draws in, then confetti.
        .onChange(of: model.setupComplete) { old, new in
            guard new, !old else { return }
            Haptics.success()
            cheers += 1
        }
        .onChange(of: model.activityLine.kind) { old, new in
            guard old != new else { return }
            if new == .done { Haptics.success() } else if new == .failed { Haptics.failure() }
        }
        .task(id: model.setupComplete) {
            guard firstRun, model.setupComplete else { return }
            try? await Task.sleep(for: .milliseconds(1800))  // let the ring close and the confetti fly
            model.setSetupSeen(true)
        }
    }

    // MARK: State → the loop

    private var links: LoopLinks {
        let card = model.clickerCard
        let eyes: LinkState = switch model.probe.sharing {
        case .live: .on
        case .starting: .pending
        case .error: .broken
        case .off: .off
        }
        let hands: LinkState = switch card {
        case .none: .off
        case .offline: .broken
        default: .on
        }
        let touch: LinkState = switch card {
        case .connected: model.probe.assistiveReady ? .on : .off
        case .finishing, .switching: .pending
        default: .off
        }
        return LoopLinks(hands: hands, touch: touch, eyes: eyes)
    }

    private var panel: Panel {
        let a = model.activityLine
        if let e = model.statusError { return .unreachable(e) }
        if a.isLive { return a.kind == .needsYou ? .needsYou : .working }
        switch model.probe.sharing {
        case .off: return .shareScreen
        case .error: return .shareFailed
        case .starting: return .shareStarting
        case .live: break
        }
        if case .offline = model.clickerCard { return .keyboardOffline }
        if !model.clickerConnected { return .keyboard }
        if !model.probe.assistiveReady { return .assistiveTouch }
        return .ready
    }

    private func word(_ p: Panel) -> String {
        switch p.mood {
        case .setup: "\(1 + links.onCount) of 4"
        case .ready: "Ready"
        case .working: "Working"
        case .needsYou: "Needs you"
        case .broken: "Broken"
        case .unreachable: "Offline"
        }
    }

    private func sub(_ p: Panel) -> String? {
        let a = model.activityLine
        // In the ring, not a banner: nothing may push "Stop sharing" down while the computer looks for it.
        if model.status?.bringingMeUp == true { return "Your computer is waking this iPhone…" }
        switch p {
        case .unreachable: return "Can't reach Phonepilot"
        case .working: return a.meta ?? "Starting…"
        case .needsYou: return "The AI is paused"
        case .shareFailed: return "Screen sharing stopped"
        case .keyboardOffline: return "The Keyboard is offline"
        case .ready: return a.kind == .idle ? "Ask from your computer" : a.meta.map { "Last task · \($0)" } ?? "Ask from your computer"
        default: return "Close the loop so the AI can use this iPhone"
        }
    }

    /// "Keyboard 3D89" under the node (the full name is in the card and Details).
    private var keyboardLabel: String {
        guard let name = model.clickerCard.name else { return "Keyboard" }
        return name.replacingOccurrences(of: "Phonepilot ", with: "")
    }

    private var linkRows: [LoopLinkList.Row] {
        let l = links
        let card = model.clickerCard
        let eyes: String = switch l.eyes {
        case .on: "Shared"
        case .pending: "Connecting…"
        case .broken: "Stopped"
        case .off: "Not shared"
        }
        let touch: String = switch card {
        case .connected: model.probe.assistiveReady ? "Bluetooth · AssistiveTouch" : "AssistiveTouch off"
        case .finishing: "Not connected yet"
        case .switching: "Switching…"
        case .elsewhere(_, let phone, _): "On \(phone)"
        case .idle: "Not in use"
        case .offline: "Can't tell"
        case .none: "Not attached"
        }
        let hands: String = switch card {
        case .none: "No Keyboard"
        case .offline: "Offline"
        default: "Online"
        }
        return [
            .init(id: "eyes", state: l.eyes, title: "Sees the screen", status: eyes, colors: [Neo.brandMid, Neo.brandStart]),
            .init(id: "touch", state: l.touch, title: "Taps and types on it", status: touch, colors: [Neo.brandEnd, Neo.brandMid]),
            .init(id: "hands", state: l.hands, title: "Keyboard takes orders", status: hands, colors: [Neo.brandStart, Neo.brandEnd]),
        ]
    }

    // MARK: Pieces

    private var topBar: some View {
        HStack(spacing: Space.s3) {
            PilotMark(size: 40)
            Wordmark(style: .title)
            Spacer(minLength: Space.s3)
            if firstRun {
                Button("Later") { model.setSetupSeen(true) }.buttonStyle(.ghost)
            } else {
                Button { Haptics.selection(); showDetails = true } label: {
                    Image(systemName: "slider.horizontal.3").font(.system(size: 17, weight: .heavy)).foregroundStyle(Neo.ink)
                        .frame(width: 44, height: 44)
                        .face(RoundedRectangle(cornerRadius: 13, style: .continuous), fill: Neo.surface)
                        .hardShadow(RoundedRectangle(cornerRadius: 13, style: .continuous), offset: Shadow.sm)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Details")
            }
        }
        .padding(.top, Space.s2)
    }

    /// The canvas leans toward whatever the screen is about: the missing part's colour, cyan while the AI works,
    /// amber when it waits on you, red when something broke; all three brand colours, softly, when ready.
    @ViewBuilder private func wash(_ p: Panel) -> some View {
        let spots: [(Color, UnitPoint, Double)] = switch p {
        case .ready: [(Neo.brandStart, .init(x: 0.5, y: 0.08), 0.16), (Neo.brandMid, .init(x: 0.12, y: 0.5), 0.14), (Neo.brandEnd, .init(x: 0.88, y: 0.5), 0.14)]
        case .working: [(Tone.ai.color, .init(x: 0.5, y: 0.3), 0.26)]
        case .needsYou: [(Tone.needs.color, .init(x: 0.5, y: 0.55), 0.38)]
        case .unreachable, .shareFailed, .keyboardOffline: [(Tone.broken.color, .init(x: 0.5, y: 0.35), 0.24)]
        case .shareScreen, .shareStarting: [(Tone.screen.color, .init(x: 0.15, y: 0.42), 0.3)]
        case .keyboard, .assistiveTouch: [(Tone.keyboard.color, .init(x: 0.85, y: 0.42), 0.3)]
        }
        ZStack {
            ForEach(0..<spots.count, id: \.self) { i in
                RadialGradient(colors: [spots[i].0.opacity(spots[i].2), .clear], center: spots[i].1, startRadius: 0, endRadius: 360)
            }
        }
        .animation(.easeInOut(duration: 0.8), value: p.key)
        .allowsHitTesting(false)
    }

    /// The computer finds this button by its text in the shared screen (it learns where iOS's sheet puts Start Sharing
    /// from the Stop Sharing button in the same place). Keep the title exactly "Stop sharing", large and ink on a
    /// plain surface, visible without scrolling, and the phrase nowhere else on this screen.
    private var stopSharing: some View {
        BroadcastButton(style: NeoButtonStyle(kind: .secondary, height: .md)) {
            Text("Stop sharing").neo(.title)
        }
        .transition(.opacity)
    }

    // MARK: The card

    @ViewBuilder private func card(_ p: Panel) -> some View {
        let a = model.activityLine
        let card = model.clickerCard
        switch p {
        case .unreachable(let e):
            PanelCard(tone: .broken, chip: "Can't reach Phonepilot", title: "Your computer is out of reach",
                      text: e + " The loop picks up again by itself once it's back.")
        case .working:
            PanelCard(tone: .ai, chip: "The AI is working", title: a.task ?? "A task from your computer") {
                HStack(alignment: .top, spacing: Space.s3) {
                    Stamp(state: .current)
                    Text(a.line).neo(.bodyStrong).foregroundStyle(Neo.ink).fixedSize(horizontal: false, vertical: true)
                }
                WorkingBar()
                if let meta = a.meta { Text(meta).neo(.mono).foregroundStyle(Neo.inkMuted) }
            }
        case .needsYou:
            PanelCard(tone: .needs, chip: "Waiting on you", title: a.line, text: a.task.map { "Task: \($0)" })
        case .shareScreen:
            PanelCard(tone: .screen, chip: "Next · the AI's eyes", title: "Show this screen to the AI",
                      text: "Tap below, then Start Sharing. Phonepilot only sends the screen when the AI asks for it.") {
                BroadcastButton(title: "Show screen to the AI", style: NeoButtonStyle.tone(.screen))
            }
        case .shareFailed:
            PanelCard(tone: .broken, chip: "Eyes lost", title: "Screen sharing stopped", text: "Start it again so the AI can see this iPhone.") {
                BroadcastButton(title: "Show screen to the AI", style: NeoButtonStyle.tone(.screen))
            }
        case .shareStarting:
            PanelCard(tone: .screen, chip: "The AI's eyes", title: "Connecting to Phonepilot…") {
                WorkingBar(fill: Tone.screen.color)
            }
        case .keyboardOffline:
            PanelCard(tone: .broken, chip: "Hands lost", title: "\(card.name ?? "The Keyboard") can't reach Phonepilot",
                      text: "It's still attached, but your computer can't reach it. Check that it has power and is on Wi-Fi.")
        case .assistiveTouch:
            PanelCard(tone: .keyboard, chip: "Next · the AI's hands", title: "Turn on AssistiveTouch",
                      text: "The Phonepilot Keyboard needs it. Settings → Accessibility → Touch → AssistiveTouch → On. Then turn off Always Show Menu so the round button stays hidden.") {
                HStack(spacing: Space.s3) {
                    Button("Open Settings") { Haptics.primary(); SystemSettings.open() }.buttonStyle(NeoButtonStyle.tone(.keyboard))
                    // iOS doesn't always tell apps that AssistiveTouch is on.
                    Button("It's on") { model.probe.assistiveConfirmed = true }.buttonStyle(NeoButtonStyle(kind: .secondary))
                }
            }
        case .keyboard:
            keyboardCard(card)
        case .ready:
            PanelCard(tone: .done, chip: "Ready for the AI", title: a.kind == .idle ? "Nothing to do" : (a.task ?? "Nothing to do"),
                      text: a.kind == .idle ? "Ask from your computer. Left at home? Keep it on the charger with Auto-Lock set to Never." : nil) {
                if a.kind != .idle {
                    HStack(alignment: .top, spacing: Space.s3) {
                        Stamp(state: a.kind == .done ? .done : (a.kind == .failed ? .failed : .skipped))
                        Text(a.line).neo(.small).foregroundStyle(Neo.inkMuted).lineLimit(3)
                    }
                }
            }
        }
    }

    @ViewBuilder private func keyboardCard(_ card: ClickerCard) -> some View {
        let notes = [model.status.flatMap(ClickerCard.updateNote), model.actionError].compactMap { $0 }
        switch card.action {
        case .attach:
            PanelCard(tone: .keyboard, chip: "Next · the AI's hands", title: "Attach the Phonepilot Keyboard",
                      text: "Keep it plugged in and close to this iPhone. iOS asks you to pick it once.", notes: notes) {
                Button { Haptics.primary(); attach = AttachRequest(entry: .attach) } label: {
                    Label { Text("Attach Phonepilot Keyboard") } icon: { ClickerGlyph(state: .base, size: 20) }
                }
                .buttonStyle(NeoButtonStyle.tone(.keyboard))
            }
        case .finish:
            PanelCard(tone: .keyboard, chip: "Next · the AI's hands", title: "Finish attaching \(card.name ?? "the Keyboard")",
                      text: card.line, notes: notes) {
                Button("Finish") { Haptics.primary(); attach = AttachRequest(entry: .finish) }.buttonStyle(NeoButtonStyle.tone(.keyboard))
            }
        case .useHere:
            PanelCard(tone: .keyboard, chip: "The AI's hands are elsewhere", title: card.line, text: "Bring it to this iPhone. It switches in a few seconds.", notes: notes) {
                Button("Use it here") { Task { await model.useHere() } }.buttonStyle(NeoButtonStyle.tone(.keyboard)).disabled(model.acting)
            }
        case nil:
            PanelCard(tone: .keyboard, chip: "The AI's hands", title: card.line, notes: notes) {
                if case .switching = card { WorkingBar(fill: Tone.keyboard.color) }
            }
        }
    }
}

// MARK: - The card shell

/// The one card under the ring: a chip in the tone of what it's about, a title, a line, then its action. Its hard shadow
/// and a faint wash carry the same tone.
private struct PanelCard<Content: View>: View {
    var tone: Tone
    var chip: String
    var title: String
    var text: String?
    var notes: [String] = []
    @ViewBuilder var content: Content

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Radius.md, style: .continuous)
        VStack(alignment: .leading, spacing: Space.s3) {
            ToneChip(text: chip, tone: tone)
            Text(title).neo(.heading).foregroundStyle(Neo.ink).fixedSize(horizontal: false, vertical: true)
            if let text { Text(text).neo(.small).foregroundStyle(Neo.inkMuted).fixedSize(horizontal: false, vertical: true) }
            ForEach(notes, id: \.self) { n in
                Text(n).neo(.small).foregroundStyle(Neo.warningText).fixedSize(horizontal: false, vertical: true)
            }
            content.padding(.top, Space.s2)
        }
        .padding(Space.s5)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(shape.fill(Neo.surface).overlay(shape.fill(tone.color.opacity(0.1))))
        .overlay(shape.strokeBorder(Neo.border, lineWidth: Border.strong))
        .hardShadow(shape, offset: Shadow.lg, color: tone.color)
        .padding(.trailing, Shadow.lg)
    }
}

extension PanelCard where Content == EmptyView {
    init(tone: Tone, chip: String, title: String, text: String? = nil, notes: [String] = []) {
        self.init(tone: tone, chip: chip, title: title, text: text, notes: notes) { EmptyView() }
    }
}

// MARK: - Details

/// Everything that isn't the loop: the auto-share switch, versions, the setup steps, Detach and Unlink.
private struct DetailsSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var confirmDetach = false
    @State private var confirmUnlink = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Space.s6) {
                    Card(label: "Left at home", tone: .computer, icon: "house.fill") { autoShareSwitch }
                    Card(label: "This iPhone and its Keyboard", tone: .keyboard, icon: "info.circle.fill") {
                        VStack(alignment: .leading, spacing: Space.s2) {
                            if let me = model.status?.me { detail("Linked as", me.name) }
                            if let c = model.status?.clicker {
                                detail("Phonepilot Keyboard", c.name)
                                detail("Keyboard version", c.fw ?? "Not seen yet")
                                if let fw = c.fw, !fwAtLeast(fw, ClickerFirmware.features) {
                                    Text("Update the Phonepilot Keyboard to \(ClickerFirmware.features)").neo(.small).foregroundStyle(Neo.warningText)
                                }
                            }
                            if let p = model.pairing { detail("Phonepilot", p.origin.host() ?? p.origin.absoluteString) }
                            detail("App version", Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "–")
                        }
                    }
                    VStack(spacing: Space.s4) {
                        NavigationLink { SetupView(revisiting: true).neoScreen() } label: { Text("Setup steps") }
                            .buttonStyle(.secondary)
                        if model.status?.clicker != nil {
                            Button("Detach Phonepilot Keyboard") { confirmDetach = true }.buttonStyle(.secondary).disabled(model.acting)
                        }
                        Button("Unlink this iPhone") { confirmUnlink = true }.buttonStyle(.danger)
                    }
                }
                .padding(Space.gutter)
            }
            .background { AuroraBackground() }
            .navigationTitle("Details")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .confirmationDialog("Detach the Phonepilot Keyboard?", isPresented: $confirmDetach, titleVisibility: .visible) {
                Button("Detach Phonepilot Keyboard", role: .destructive) { Task { await model.detach() } }
            } message: {
                Text("The AI can't tap on this phone until you attach a Phonepilot Keyboard again. The Keyboard stays paired, so that's quick.")
            }
            .confirmationDialog("Unlink this iPhone?", isPresented: $confirmUnlink, titleVisibility: .visible) {
                Button("Unlink", role: .destructive) { dismiss(); model.unlink() }
            } message: {
                Text("Phonepilot stops seeing this iPhone. To use it again, scan a new code from the computer.")
            }
        }
        .presentationDragIndicator(.visible)
        .presentationCornerRadius(Radius.sheet + 8)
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
            Text("Keep it on the charger and set Settings → Display & Brightness → Auto-Lock to Never.")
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

// MARK: - Setup

/// Straight after linking: the Loop itself, closing one arc at a time (`HomeView(firstRun:)`). From Details: the same
/// steps as a list, each ticking itself as soon as iOS (or Phonepilot) can see it.
struct SetupView: View {
    @Environment(AppModel.self) private var model
    var revisiting = false
    @State private var attach: AttachRequest?

    var body: some View {
        if revisiting { list } else { HomeView(firstRun: true) }
    }

    private var list: some View {
        let steps = steps
        return ScrollView {
            VStack(alignment: .leading, spacing: Space.s6) {
                StepProgress(done: steps.filter { $0.state == .done }.count, total: steps.count)
                Card(tone: .computer) {
                    StepList(steps: steps) { step in action(for: step) }
                }
            }
            .padding(Space.gutter)
            .frame(maxWidth: 560)
            .frame(maxWidth: .infinity)
        }
        .navigationTitle("Setup steps")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $attach) { AttachSheet(request: $0) }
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
        return [
            StepRow(id: "linked", title: "Linked to Phonepilot", detail: model.status?.me.map { "Linked as \($0.name)" }, state: .done),
            StepRow(id: "screen", title: "AI can see the screen", detail: screenDetail, state: screen),
            StepRow(id: "permissions", title: "AssistiveTouch on",
                    detail: probe.assistiveReady ? nil
                        : "The Phonepilot Keyboard needs it. Settings → Accessibility → Touch → AssistiveTouch → On. Then turn off Always Show Menu so the round button stays hidden.",
                    state: probe.assistiveReady ? .done : .needsYou),
            StepRow(id: "clicker", title: "Phonepilot Keyboard attached",
                    detail: model.clickerConnected ? card.name : (card == .none ? "Attach a Phonepilot Keyboard so the AI can tap and type on this phone." : card.line),
                    state: model.clickerConnected ? .done : .needsYou),
        ]
    }

    @ViewBuilder private func action(for step: StepRow) -> some View {
        if step.state != .done {
            switch step.id {
            case "screen" where step.state != .current:
                BroadcastButton(title: "Show screen to the AI", style: NeoButtonStyle.tone(.screen)).padding(.top, Space.s2)
            case "permissions":
                HStack(spacing: Space.s3) {
                    Button("Open Settings") { Haptics.primary(); SystemSettings.open() }.buttonStyle(NeoButtonStyle.tone(.keyboard, small: true))
                    Button("It's on") { model.probe.assistiveConfirmed = true }.buttonStyle(.secondarySmall)
                }
                .padding(.top, Space.s2)
            case "clicker":
                switch model.clickerCard.action {
                case .attach: Button("Attach Phonepilot Keyboard") { Haptics.primary(); attach = AttachRequest(entry: .attach) }.buttonStyle(NeoButtonStyle.tone(.keyboard))
                case .finish: Button("Finish") { Haptics.primary(); attach = AttachRequest(entry: .finish) }.buttonStyle(NeoButtonStyle.tone(.keyboard))
                case .useHere: Button("Use it here") { Task { await model.useHere() } }.buttonStyle(NeoButtonStyle.tone(.keyboard)).disabled(model.acting)
                case nil: EmptyView()
                }
            default:
                EmptyView()
            }
        }
    }
}
