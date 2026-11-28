import PhoneBridgeKit
import SwiftUI

/// Identifies one opening of the attach sheet.
struct AttachRequest: Identifiable, Equatable {
    let id = UUID()
    let entry: AttachEntry
}

/// Runs `AttachFlow` for the sheet and answers its questions through the sheet's UI.
@Observable @MainActor
final class AttachController: AttachPrompts {
    private(set) var phase: AttachPhase = .idle
    /// Latest report per Clicker step, for the step list.
    private(set) var steps: [SetupStep: (state: SetupStepState, detail: String?)] = [:]
    private(set) var wifiPrompt: WifiPrompt?
    private(set) var askingMouse = false
    private(set) var showTarget = false

    @ObservationIgnored private var flow: AttachFlow?
    @ObservationIgnored private var run: Task<Void, Never>?
    /// Which run `run` is: a cancelled run finishing late (still flushing reports) mustn't clear a newer one.
    @ObservationIgnored private var runId = UUID()
    @ObservationIgnored private var wifiAnswer: CheckedContinuation<WifiAnswer, Never>?
    @ObservationIgnored private var mouseAnswer: CheckedContinuation<Bool, Never>?
    @ObservationIgnored private var targetShown: CheckedContinuation<Void, Never>?
    /// Armed when the target appears, before the tap is asked for: the Keyboard's tap lands before its ack comes back.
    @ObservationIgnored private let tapLatch = TestTapLatch()
    @ObservationIgnored private let picker = ClickerPicker()
    /// The app model of the running attach: where AssistiveTouch's state lives (SetupProbe).
    @ObservationIgnored private weak var model: AppModel?

    func start(_ entry: AttachEntry, model: AppModel) {
        let log = Log.attach
        self.model = model
        guard run == nil else {
            log.notice("start(\(String(describing: entry), privacy: .public)) ignored: an attach is already running")
            return
        }
        guard let api = model.api else {
            // Nothing to report to: there is no link.
            log.error("start(\(String(describing: entry), privacy: .public)) refused: this iPhone isn't linked (no pairing)")
            phase = .failed(AttachFailure(message: "This iPhone isn't linked to Phonepilot. Scan the code on the computer's Add phone screen first."))
            return
        }
        log.notice("""
            start(\(String(describing: entry), privacy: .public)): origin=\(api.origin.absoluteString, privacy: .public) \
            phoneId=\(model.pairing?.phoneId ?? "nil", privacy: .public) linked=\(model.linked, privacy: .public) \
            accessorySetup=\(AccessorySupport.available, privacy: .public) \
            iOS \(ProcessInfo.processInfo.operatingSystemVersionString, privacy: .public)
            """)
        if !model.linked {
            log.error("start: this phone was removed from Phonepilot; reports won't reach the server")
        }
        steps = [:]
        let flow = AttachFlow(server: api, picker: picker, prompts: self, report: { [weak self, weak model] step, state, detail in
            self?.steps[step] = (state, detail)
            if let model { model.report(step, state, detail) } else {
                log.error("report \(SetupReport(step, state, detail: detail).logLine, privacy: .public) lost: the app model is gone")
            }
            if state == .done { Haptics.stepDone() }
        }, flush: { [weak model] in
            await model?.flushReports()
        })
        flow.onPhase = { [weak self] p in
            guard let self else { return }
            withAnimation(Motion.standard) { self.phase = p }
            if p == .done { Haptics.success() }
            if case .failed = p { Haptics.failure() }
        }
        self.flow = flow
        let id = UUID()
        runId = id
        run = Task { [weak self] in
            await flow.run(entry, phoneId: model.pairing?.phoneId, accessorySetupAvailable: AccessorySupport.available)
            log.notice("attach run finished: \(String(describing: flow.phase), privacy: .public)")
            if self?.runId == id { self?.run = nil }
            await model.refreshStatus()
        }
    }

    func retryTap(model: AppModel) {
        guard let flow, run == nil else { return }
        let id = UUID()
        runId = id
        run = Task { [weak self] in
            await flow.retryTestTap()
            if self?.runId == id { self?.run = nil }
            await model.refreshStatus()
        }
    }

    func skipTap(model: AppModel) {
        flow?.skipTestTap()
        Task { await model.flushReports() }
    }

    /// The sheet closed (or "Try again"): stop waiting on anything.
    func cancel(_ why: String) {
        Log.attach.notice("cancel (\(why, privacy: .public)): run \(self.run == nil ? "idle" : "running", privacy: .public), phase \(String(describing: self.phase), privacy: .public)")
        run?.cancel()
        run = nil
        // The flow holds this controller strongly (as its prompts): drop it, or the closed sheet's controller, flow and
        // accessory session never go away.
        flow = nil
        wifiAnswer?.resume(returning: .cancel); wifiAnswer = nil
        mouseAnswer?.resume(returning: false); mouseAnswer = nil
        targetShown?.resume(); targetShown = nil
        tapLatch.cancel()
        wifiPrompt = nil; askingMouse = false; showTarget = false
    }

    // MARK: AttachPrompts

    func wifi(_ prompt: WifiPrompt) async -> WifiAnswer {
        wifiPrompt = prompt
        return await withCheckedContinuation { wifiAnswer = $0 }
    }

    func answerWifi(_ a: WifiAnswer) {
        wifiPrompt = nil
        wifiAnswer?.resume(returning: a)
        wifiAnswer = nil
    }

    func confirmMousePick() async -> Bool {
        askingMouse = true
        return await withCheckedContinuation { mouseAnswer = $0 }
    }

    func answerMouse(_ go: Bool) {
        askingMouse = false
        mouseAnswer?.resume(returning: go)
        mouseAnswer = nil
    }

    func showTestTarget() async {
        showTarget = true
        await withCheckedContinuation { targetShown = $0 }
    }

    /// The full-screen target appeared: from now on a tap on it counts, also one that lands before the flow waits.
    func targetAppeared() {
        tapLatch.arm()
        targetShown?.resume()
        targetShown = nil
    }

    func tapLanded(within timeout: Duration) async -> Bool {
        let landed = await tapLatch.wait(timeout: timeout)
        showTarget = false
        return landed
    }

    /// The Clicker's tap reached the target.
    func targetTapped() {
        tapLatch.tapped()
    }

    func phoneSSID() async -> String? { await PhoneWifi.currentSSID() }

    var assistiveTouchOn: Bool { model?.probe.assistiveReady ?? true }

    /// Checks twice a second: iOS reports AssistiveTouch itself, or the person taps "It's on" on this sheet.
    func waitForAssistiveTouch() async -> Bool {
        while !(model?.probe.assistiveReady ?? true) {
            if Task.isCancelled { return false }
            try? await Task.sleep(for: .milliseconds(500))
        }
        return !Task.isCancelled
    }
}

// MARK: - The sheet

struct AttachSheet: View {
    let request: AttachRequest
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var controller = AttachController()
    @State private var cheers = 0

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Space.s7) {
                    header.rise(0)
                    panel
                        .id(panelKey)
                        .transition(.asymmetric(insertion: .scale(scale: 0.94).combined(with: .opacity), removal: .opacity))
                    Card(label: "Steps", tone: .keyboard, icon: "list.bullet") {
                        StepList(steps: rows) { _ in EmptyView() }
                    }
                    .rise(1)
                }
                .padding(Space.gutter)
                .animation(Motion.insert, value: panelKey)
            }
            .background { AuroraBackground() }
            .overlay { ConfettiBurst(trigger: cheers).ignoresSafeArea() }
            .navigationTitle(request.entry == .finish ? "Finish attaching" : "Attach Phonepilot Keyboard")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(controller.phase == .done ? "Close" : "Cancel") { close() }
                }
            }
            .safeAreaInset(edge: .bottom) { bottomAction }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .presentationCornerRadius(Radius.sheet + 8)
        .onAppear { controller.start(request.entry, model: model) }
        .onChange(of: controller.phase) { _, p in if p == .done { cheers += 1 } }
        // A full-screen cover (the test tap's target) hides the sheet and SwiftUI may report that as a disappearance:
        // that is not the sheet closing, so the attach goes on.
        .onDisappear { if !controller.showTarget { controller.cancel("sheet disappeared") } }
        .onChange(of: controller.phase) { _, p in if p == .cancelled { dismiss() } }
        .sheet(isPresented: Binding(get: { controller.wifiPrompt != nil }, set: { if !$0 { controller.answerWifi(.cancel) } })) {
            if let prompt = controller.wifiPrompt {
                WifiForm(prompt: prompt) { controller.answerWifi($0) }
            }
        }
        .fullScreenCover(isPresented: Binding(get: { controller.showTarget }, set: { _ in })) {
            TestTapTarget(onAppear: controller.targetAppeared, onTap: controller.targetTapped)
        }
    }

    private func close() {
        controller.cancel("closed by the person")
        dismiss()
    }

    /// Changes only when the panel shows a different kind of thing, so the panel swaps with a transition.
    private var panelKey: String {
        switch controller.phase {
        case .idle, .preparing, .connecting, .joiningWifi, .goingOnline, .waitingConnected, .picking, .wifi, .testTap: "waiting"
        case .pickMouse: "pickMouse"
        case .needsAssistiveTouch: "assistive"
        case .settings: "settings"
        case .waitingOnline: "online"
        case .done: "done"
        case .notFound, .unavailable, .failed: "problem"
        case .cancelled: "cancelled"
        }
    }

    private var header: some View {
        HStack(alignment: .center, spacing: Space.s5) {
            GlyphTile(tone: controller.phase == .done ? .done : .keyboard, size: 76) {
                ClickerGlyph(state: controller.phase == .done ? .attached : .base, size: Size.glyphHero)
            }
            .keyframeAnimator(initialValue: 1.0, trigger: controller.phase == .done) { v, scale in v.scaleEffect(scale) } keyframes: { _ in
                SpringKeyframe(0.8, duration: 0.12)
                SpringKeyframe(1.0, duration: 0.6, spring: .bouncy)
            }
            Text(request.entry == .finish
                 ? "The computer attached a Phonepilot Keyboard to this iPhone. Finish attaching it here."
                 : "Keep the Phonepilot Keyboard plugged in and close to this iPhone.")
                .neo(.body).foregroundStyle(Neo.inkMuted).fixedSize(horizontal: false, vertical: true)
        }
    }

    /// What is happening now, and the one thing to do.
    @ViewBuilder private var panel: some View {
        switch controller.phase {
        case .idle, .preparing, .connecting, .joiningWifi, .goingOnline, .waitingConnected, .picking, .wifi, .testTap:
            Card(tone: .keyboard) {
                VStack(alignment: .leading, spacing: Space.s4) {
                    waitingLine
                    WorkingBar(fill: Tone.keyboard.color)
                }
            }
        case .pickMouse:
            Card(label: "One more pick", tone: .needs, icon: "hand.tap.fill") {
                Text("The Phonepilot Keyboard restarted for this iPhone. Pick it once more so iOS connects it.")
                    .neo(.body).foregroundStyle(Neo.ink).fixedSize(horizontal: false, vertical: true)
            }
        case .needsAssistiveTouch:
            Card(label: "Turn on AssistiveTouch", tone: .needs, icon: "hand.point.up.left.fill") {
                VStack(alignment: .leading, spacing: Space.s3) {
                    Text("The Phonepilot Keyboard is connected, but iOS only follows its taps with AssistiveTouch on. Settings → Accessibility → Touch → AssistiveTouch → On, then turn off Always Show Menu so the round button stays hidden.")
                        .neo(.body).foregroundStyle(Neo.ink).fixedSize(horizontal: false, vertical: true)
                    Text("Then come back. The test tap starts by itself.")
                        .neo(.small).foregroundStyle(Neo.inkMuted).fixedSize(horizontal: false, vertical: true)
                }
            }
        case .settings(let bt):
            Card(label: "In Settings", tone: .screen, icon: "gearshape.fill") {
                VStack(alignment: .leading, spacing: Space.s3) {
                    Group {
                        if let bt {
                            Text("Open Settings → Bluetooth and tap \(Text(bt).bold()).")
                        } else {
                            Text("Open Settings → Bluetooth and tap \(ClickerFirmware.bluetoothNameFallback).")
                        }
                    }
                    .neo(.body).foregroundStyle(Neo.ink).fixedSize(horizontal: false, vertical: true)
                    if let bt, let former = ClickerFirmware.formerBluetoothName(bt) {
                        Text("iOS may still list it under an old name, \(former).")
                            .neo(.small).foregroundStyle(Neo.inkMuted).fixedSize(horizontal: false, vertical: true)
                    }
                    Text("Then come back. This step ticks by itself once the Phonepilot Keyboard is connected.")
                        .neo(.small).foregroundStyle(Neo.inkMuted).fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: Space.s3) {
                        StatusDot(state: .attaching)
                        Text("Waiting for the Phonepilot Keyboard").neo(.small).foregroundStyle(Neo.inkMuted)
                    }
                }
            }
        case .waitingOnline(let text):
            Card(label: "On the computer", tone: .computer, icon: "desktopcomputer") {
                VStack(alignment: .leading, spacing: Space.s3) {
                    Text(text).neo(.body).foregroundStyle(Neo.ink).fixedSize(horizontal: false, vertical: true)
                    Text("This step ticks by itself once the Phonepilot Keyboard is online.")
                        .neo(.small).foregroundStyle(Neo.inkMuted).fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: Space.s3) {
                        StatusDot(state: .attaching)
                        Text("Waiting for the Phonepilot Keyboard").neo(.small).foregroundStyle(Neo.inkMuted)
                    }
                }
            }
        case .done:
            Card(tone: .done) {
                HStack(spacing: Space.s4) {
                    Stamp(state: .done, size: Size.stampLarge)
                    Text("Ready. The AI can tap and type on this phone.").neo(.bodyStrong).foregroundStyle(Neo.ink)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        case .notFound:
            problem(AttachRoute.noClickerText)
        case .unavailable(let text):
            problem(text)
        case .failed(let f):
            problem(f.message, note: failedAtSetup ? ClickerSetupText.onComputer : nil)
        case .cancelled:
            EmptyView()
        }
    }

    private var waitingLine: some View {
        HStack(spacing: Space.s4) {
            StatusDot(state: .connecting, size: Size.dotLarge)
            Text(waitingText).neo(.bodyStrong).foregroundStyle(Neo.ink).fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }

    private var waitingText: String {
        switch controller.phase {
        case .preparing(let line): line
        case .picking: "Pick your Phonepilot Keyboard in the list iOS shows."
        case .connecting(let name): "Connecting to \(name)…"
        case .wifi: "Choose the Wi-Fi network for the Phonepilot Keyboard"
        case .joiningWifi(let ssid): "The Phonepilot Keyboard is joining \(ssid)…"
        case .goingOnline: "The Phonepilot Keyboard is connecting to Phonepilot…"
        case .waitingConnected: "Waiting for iOS to connect the Phonepilot Keyboard…"
        case .testTap: "Don't touch the screen. The Phonepilot Keyboard taps the target."
        default: "Starting…"
        }
    }

    /// The run stopped at the Clicker's Wi-Fi or online step (the part the computer can also do over USB).
    private var failedAtSetup: Bool {
        controller.steps[.clickerWifi]?.state == .failed || controller.steps[.clickerOnline]?.state == .failed
    }

    private func problem(_ text: String, note: String? = nil) -> some View {
        Card(tone: .broken) {
            HStack(alignment: .top, spacing: Space.s4) {
                Stamp(state: .failed, size: Size.stampLarge)
                VStack(alignment: .leading, spacing: Space.s3) {
                    Text(text).neo(.body).foregroundStyle(Neo.ink).fixedSize(horizontal: false, vertical: true)
                    if let note {
                        Text(note).neo(.small).foregroundStyle(Neo.inkMuted).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
    }

    @ViewBuilder private var bottomAction: some View {
        VStack(spacing: Space.s3) {
            switch controller.phase {
            case .pickMouse where controller.askingMouse:
                Button("Continue") { Haptics.primary(); controller.answerMouse(true) }.buttonStyle(NeoButtonStyle.tone(.keyboard))
            case .settings:
                Button("Open Settings") { Haptics.primary(); SystemSettings.open() }.buttonStyle(NeoButtonStyle.tone(.screen))
            case .needsAssistiveTouch:
                Button("Open Settings") { Haptics.primary(); SystemSettings.open() }.buttonStyle(NeoButtonStyle.tone(.keyboard))
                // iOS doesn't always tell apps that AssistiveTouch is on.
                Button("It's on") { model.probe.assistiveConfirmed = true }.buttonStyle(.ghost)
            case .done:
                Button("Done") { close() }.buttonStyle(.primary)
            case .failed(let f) where f.atTestTap:
                Button("Try the tap again") { Haptics.primary(); controller.retryTap(model: model) }.buttonStyle(NeoButtonStyle.tone(.keyboard))
                Button("Skip the test") { controller.skipTap(model: model) }.buttonStyle(.ghost)
            case .failed, .notFound:
                Button("Try again") { Haptics.primary(); controller.cancel("try again"); controller.start(request.entry, model: model) }
                    .buttonStyle(NeoButtonStyle.tone(.keyboard))
            case .unavailable:
                Button("Close") { close() }.buttonStyle(.secondary)
            default:
                EmptyView()
            }
        }
        .padding(.horizontal, Space.gutter)
        .padding(.bottom, Space.s5)
        .padding(.top, Space.s3)
        .background {
            if hasBottomAction { Rectangle().fill(.ultraThinMaterial).ignoresSafeArea(edges: .bottom) }
        }
        .animation(Motion.standard, value: panelKey)
    }

    private var hasBottomAction: Bool {
        switch controller.phase {
        case .pickMouse: controller.askingMouse
        case .settings, .needsAssistiveTouch, .done, .failed, .notFound, .unavailable: true
        default: false
        }
    }

    private var rows: [StepRow] {
        let words: [(SetupStep, String)] = [(.clickerFound, "Phonepilot Keyboard found"), (.clickerConnected, "Phonepilot Keyboard connected"),
                                            (.clickerWifi, "Phonepilot Keyboard on Wi-Fi"), (.clickerOnline, "Phonepilot Keyboard online"), (.testTap, "Test tap")]
        return words.map { step, title in
            let r = controller.steps[step]
            let state: StampState = switch r?.state {
            case .active: .current
            case .done: .done
            case .failed: .failed
            case .skipped: .skipped
            case nil: .pending
            }
            let detail = r?.state == .skipped ? "Not needed" : r?.detail
            return StepRow(id: step.rawValue, title: title, detail: detail, state: state)
        }
    }
}

// MARK: - Wi-Fi

/// The Clicker's networks, strongest first; this iPhone's network preselected when iOS says which it is.
struct WifiForm: View {
    let prompt: WifiPrompt
    let answer: (WifiAnswer) -> Void
    @State private var ssid = ""
    @State private var password = ""
    @State private var other = false
    @FocusState private var passwordFocused: Bool

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Space.s5) {
                    if let e = prompt.error {
                        HStack(alignment: .top, spacing: Space.s3) {
                            Stamp(state: .failed)
                            Text(e).neo(.small).foregroundStyle(Neo.dangerText).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    if prompt.preselected == nil || other {
                        networkList
                    } else {
                        HStack {
                            Text(ssid).neo(.heading).foregroundStyle(Neo.ink)
                            Spacer()
                            Button("Other network") { other = true }.buttonStyle(.ghost)
                        }
                    }
                    if !ssid.isEmpty && prompt.isSecure(ssid) {
                        SecureField("Password", text: $password)
                            .textContentType(.password)
                            .focused($passwordFocused)
                            .submitLabel(.join)
                            .onSubmit(join)
                            .neoField()
                    }
                    Text(ClickerSetupText.onComputer).neo(.small).foregroundStyle(Neo.inkMuted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(Space.gutter)
            }
            .background { AuroraBackground() }
            .navigationTitle("Wi-Fi for the Keyboard")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { answer(.cancel) } }
            }
            .safeAreaInset(edge: .bottom) {
                Button("Join") { join() }
                    .buttonStyle(NeoButtonStyle.tone(.keyboard))
                    .disabled(ssid.isEmpty)
                    .padding(Space.gutter)
                    .background(.ultraThinMaterial)
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .onAppear {
            ssid = prompt.preselected ?? ""
            if !ssid.isEmpty { passwordFocused = true }
        }
    }

    private func join() {
        guard !ssid.isEmpty else { return }
        Haptics.primary()
        answer(.join(ssid: ssid, password: prompt.isSecure(ssid) ? password : ""))
    }

    @ViewBuilder private var networkList: some View {
        if prompt.networks.isEmpty {
            Text("The Phonepilot Keyboard found no networks. Type the network's name.").neo(.small).foregroundStyle(Neo.inkMuted)
            TextField("Network name", text: $ssid).textInputAutocapitalization(.never).autocorrectionDisabled().neoField()
        } else {
            VStack(spacing: 0) {
                ForEach(prompt.networks, id: \.ssid) { n in
                    Button {
                        Haptics.selection()
                        ssid = n.ssid
                        password = ""
                        if n.secure { passwordFocused = true }
                    } label: {
                        HStack(spacing: Space.s4) {
                            Image(systemName: "wifi", variableValue: Double(n.bars) / 4).fontWeight(.semibold)
                            Text(n.ssid).neo(.body).foregroundStyle(Neo.ink)
                            Spacer()
                            if n.secure { Image(systemName: "lock.fill").font(.caption).foregroundStyle(Neo.inkSubtle) }
                            if ssid == n.ssid { Image(systemName: "checkmark").fontWeight(.bold).foregroundStyle(Neo.accentText) }
                        }
                        .frame(minHeight: Size.touchTarget)
                        .padding(.horizontal, Space.s4)
                        .background(ssid == n.ssid ? Neo.surfaceSelected : Color.clear)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(Neo.ink)
                    .accessibilityAddTraits(ssid == n.ssid ? .isSelected : [])
                    if n != prompt.networks.last { CardRule() }
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: Radius.sm, style: .continuous))
            .face(RoundedRectangle(cornerRadius: Radius.sm, style: .continuous), fill: Neo.surface)
            .hardShadow(RoundedRectangle(cornerRadius: Radius.sm, style: .continuous), offset: Shadow.md, color: Tone.keyboard.color)
        }
    }
}

// MARK: - Test tap

/// Full screen, with the target at the exact middle of the screen, where the Clicker's test tap lands.
struct TestTapTarget: View {
    let onAppear: () -> Void
    let onTap: () -> Void
    @State private var hit = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            Neo.screenBackdrop.ignoresSafeArea()
            RadialGradient(colors: [Neo.brandStart.opacity(0.55), Neo.brandMid.opacity(0.18), .clear], center: .center, startRadius: 20, endRadius: 420)
                .ignoresSafeArea()
            VStack(spacing: Space.s3) {
                ToneChip(text: "Test tap", tone: .ai, icon: "hand.tap.fill")
                Text("Don't touch the screen. The Phonepilot Keyboard taps the target.").neo(.body).foregroundStyle(.white)
                    .multilineTextAlignment(.center)
                Spacer()
            }
            .padding(.top, 80)
            .padding(.horizontal, Space.gutter)
            if !reduceMotion && !hit {
                // Rings calling the tap in toward the middle.
                TimelineView(.animation) { ctx in
                    let t = ctx.date.timeIntervalSinceReferenceDate
                    ZStack {
                        ForEach(0..<3) { i in
                            let q = (t / 1.8 + Double(i) / 3).truncatingRemainder(dividingBy: 1)
                            Circle().stroke(Neo.tapMarker.opacity(q * 0.7), lineWidth: 3)
                                .frame(width: 140 + (1 - q) * 200, height: 140 + (1 - q) * 200)
                        }
                    }
                }
                .allowsHitTesting(false)
            }
            ZStack {
                Circle().fill(Neo.tapMarker.opacity(0.15)).frame(width: 140, height: 140)
                Circle().stroke(Neo.tapMarker, lineWidth: 6).frame(width: 140, height: 140)
                Circle().fill(Neo.tapMarker).frame(width: 24, height: 24)
                if hit { Image(systemName: "checkmark").font(.system(size: 44, weight: .black)).foregroundStyle(.white).transition(.scale) }
            }
            .scaleEffect(hit && !reduceMotion ? 1.3 : 1)
            .opacity(hit ? 0.6 : 1)
            .frame(width: 220, height: 220)
            .contentShape(Circle())
            .onTapGesture {
                withAnimation(Motion.insert) { hit = true }
                onTap()
            }
            .accessibilityLabel("Test tap target")
        }
        .ignoresSafeArea()
        .onAppear(perform: onAppear)
    }
}
