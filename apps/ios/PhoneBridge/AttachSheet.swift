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
    @ObservationIgnored private var tapped: CheckedContinuation<Bool, Never>?
    @ObservationIgnored private var tapToken = UUID()
    @ObservationIgnored private let picker = ClickerPicker()

    func start(_ entry: AttachEntry, model: AppModel) {
        let log = Log.attach
        guard run == nil else {
            log.notice("start(\(String(describing: entry), privacy: .public)) ignored: an attach is already running")
            return
        }
        guard let api = model.api else {
            // Nothing to report to: there is no link.
            log.error("start(\(String(describing: entry), privacy: .public)) refused: this iPhone isn't linked (no pairing)")
            phase = .failed(AttachFailure(message: "This iPhone isn't linked to esp-auto. Scan the code on the computer's Add phone screen first."))
            return
        }
        log.notice("""
            start(\(String(describing: entry), privacy: .public)): origin=\(api.origin.absoluteString, privacy: .public) \
            phoneId=\(model.pairing?.phoneId ?? "nil", privacy: .public) linked=\(model.linked, privacy: .public) \
            accessorySetup=\(AccessorySupport.available, privacy: .public) \
            iOS \(ProcessInfo.processInfo.operatingSystemVersionString, privacy: .public)
            """)
        if !model.linked {
            log.error("start: this phone was removed from esp-auto; reports won't reach the server")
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
        wifiAnswer?.resume(returning: .cancel); wifiAnswer = nil
        mouseAnswer?.resume(returning: false); mouseAnswer = nil
        targetShown?.resume(); targetShown = nil
        tapped?.resume(returning: false); tapped = nil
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

    /// The full-screen target appeared.
    func targetAppeared() {
        targetShown?.resume()
        targetShown = nil
    }

    func tapLanded(within timeout: Duration) async -> Bool {
        let token = UUID()
        tapToken = token
        let landed = await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
            tapped = c
            Task { [weak self] in
                try? await Task.sleep(for: timeout)
                guard let self, self.tapToken == token else { return }
                self.tapped?.resume(returning: false)
                self.tapped = nil
            }
        }
        showTarget = false
        return landed
    }

    /// The Clicker's tap reached the target.
    func targetTapped() {
        tapped?.resume(returning: true)
        tapped = nil
    }

    func phoneSSID() async -> String? { await PhoneWifi.currentSSID() }
}

// MARK: - The sheet

struct AttachSheet: View {
    let request: AttachRequest
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var controller = AttachController()

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Space.s7) {
                    header
                    panel
                    StepList(steps: rows) { _ in EmptyView() }
                }
                .padding(Space.gutter)
            }
            .background(Neo.surface)
            .navigationTitle(request.entry == .finish ? "Finish attaching" : "Attach Clicker")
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
        .overlay(alignment: .top) { Rectangle().fill(Neo.border).frame(height: Border.strong).ignoresSafeArea() }
        .onAppear { controller.start(request.entry, model: model) }
        .onDisappear { controller.cancel("sheet disappeared") }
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

    private var header: some View {
        HStack(alignment: .center, spacing: Space.s4) {
            ClickerGlyph(state: controller.phase == .done ? .attached : .base, size: Size.glyphHero).foregroundStyle(Neo.ink)
            Text(request.entry == .finish
                 ? "The computer attached a Clicker to this iPhone. Finish the Bluetooth part here."
                 : "Keep the Clicker plugged in and close to this iPhone.")
                .neo(.body).foregroundStyle(Neo.inkMuted).fixedSize(horizontal: false, vertical: true)
        }
    }

    /// What is happening now, and the one thing to do.
    @ViewBuilder private var panel: some View {
        switch controller.phase {
        case .idle, .preparing, .connecting, .joiningWifi, .goingOnline, .waitingConnected, .picking, .wifi, .testTap:
            Card { waitingLine }
        case .pickMouse:
            Card(label: "One more pick") {
                Text("The Clicker restarted for this iPhone. Pick it once more so iOS connects it.")
                    .neo(.body).foregroundStyle(Neo.ink).fixedSize(horizontal: false, vertical: true)
            }
        case .settings(let bt):
            Card(label: "In Settings") {
                VStack(alignment: .leading, spacing: Space.s3) {
                    Text("Open Settings → Bluetooth and tap \(Text(bt ?? "the Clicker whose name ends in -A").bold()).")
                        .neo(.body).foregroundStyle(Neo.ink).fixedSize(horizontal: false, vertical: true)
                    Text("Then come back. This step ticks by itself once the Clicker is connected.")
                        .neo(.small).foregroundStyle(Neo.inkMuted).fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: Space.s3) {
                        StatusDot(state: .attaching)
                        Text("Waiting for the Clicker").neo(.small).foregroundStyle(Neo.inkMuted)
                    }
                }
            }
        case .done:
            Card {
                HStack(spacing: Space.s4) {
                    Stamp(state: .done, size: Size.stampLarge)
                    Text("The Clicker is attached. The AI can tap on this iPhone now.").neo(.bodyStrong).foregroundStyle(Neo.ink)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        case .notFound:
            problem(AttachRoute.noClickerText)
        case .unavailable(let text):
            problem(text)
        case .failed(let f):
            problem(f.message)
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
        case .picking: "Pick your Clicker in the list iOS shows."
        case .connecting(let name): "Connecting to \(name)…"
        case .wifi: "Choose the Wi-Fi for the Clicker."
        case .joiningWifi(let ssid): "The Clicker is joining \(ssid)…"
        case .goingOnline: "The Clicker is connecting to esp-auto…"
        case .waitingConnected: "Waiting for iOS to connect the Clicker…"
        case .testTap: "Test tap: hands off the screen."
        default: "Starting…"
        }
    }

    private func problem(_ text: String) -> some View {
        Card {
            HStack(alignment: .top, spacing: Space.s4) {
                Stamp(state: .failed, size: Size.stampLarge)
                Text(text).neo(.body).foregroundStyle(Neo.ink).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    @ViewBuilder private var bottomAction: some View {
        VStack(spacing: Space.s3) {
            switch controller.phase {
            case .pickMouse where controller.askingMouse:
                Button("Continue") { Haptics.primary(); controller.answerMouse(true) }.buttonStyle(.primary)
            case .settings:
                Button("Open Settings") { Haptics.primary(); SystemSettings.open() }.buttonStyle(.primary)
            case .done:
                Button("Done") { close() }.buttonStyle(.primary)
            case .failed(let f) where f.atTestTap:
                Button("Try the tap again") { Haptics.primary(); controller.retryTap(model: model) }.buttonStyle(.primary)
                Button("Skip the test") { controller.skipTap(model: model) }.buttonStyle(.ghost)
            case .failed, .notFound:
                Button("Try again") { Haptics.primary(); controller.cancel("try again"); controller.start(request.entry, model: model) }
                    .buttonStyle(.primary)
            case .unavailable:
                Button("Close") { close() }.buttonStyle(.secondary)
            default:
                EmptyView()
            }
        }
        .padding(.horizontal, Space.gutter)
        .padding(.bottom, Space.s5)
        .padding(.top, Space.s3)
        .background(Neo.surface)
    }

    private var rows: [StepRow] {
        let words: [(SetupStep, String)] = [(.clickerFound, "Clicker found"), (.clickerConnected, "Clicker connected"),
                                            (.clickerWifi, "Clicker on Wi-Fi"), (.clickerOnline, "Clicker online"), (.testTap, "Test tap")]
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
                }
                .padding(Space.gutter)
            }
            .background(Neo.surface)
            .navigationTitle("Wi-Fi for the Clicker")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { answer(.cancel) } }
            }
            .safeAreaInset(edge: .bottom) {
                Button("Join") { join() }
                    .buttonStyle(.primary)
                    .disabled(ssid.isEmpty)
                    .padding(Space.gutter)
                    .background(Neo.surface)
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
            Text("The Clicker found no networks. Type the network's name.").neo(.small).foregroundStyle(Neo.inkMuted)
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
            .face(RoundedRectangle(cornerRadius: Radius.sm), fill: Neo.surface)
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
            VStack {
                Text("Test tap").neo(.label).foregroundStyle(Color.white.opacity(0.8))
                Text("Hands off: the Clicker taps the ring.").neo(.body).foregroundStyle(.white)
                Spacer()
            }
            .padding(.top, 80)
            ZStack {
                Circle().stroke(Neo.tapMarker, lineWidth: 6).frame(width: 140, height: 140)
                Circle().fill(Neo.tapMarker).frame(width: 24, height: 24)
            }
            .scaleEffect(hit && !reduceMotion ? 1.3 : 1)
            .opacity(hit ? 0.4 : 1)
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
