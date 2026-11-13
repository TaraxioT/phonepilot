import SwiftUI

// "Board" design system for iOS: design/system.md ("Phone app: Board" + "Shared neobrutalist rules"), values from
// design/tokens.json (`shared` + `app`). The app looks like the PCB it drives: solder-mask purple ground, silkscreen
// cards with ink outlines and hard offset shadows, gold pads. Dark purple only.
// Change a value in tokens.json first, then here and in the Android Theme.kt.

// MARK: - Colour roles

extension Color {
    /// `0xRRGGBB`
    init(hex: UInt32) {
        self.init(.sRGB,
                  red: Double((hex >> 16) & 0xFF) / 255,
                  green: Double((hex >> 8) & 0xFF) / 255,
                  blue: Double(hex & 0xFF) / 255)
    }
}

extension ShapeStyle where Self == Color {
    /// Solder mask: the screen ground.
    static var board: Color { Color(hex: 0x4B2A86) }
    /// Deeper panels and the unfilled trace.
    static var boardDeep: Color { Color(hex: 0x341C61) }
    /// Silkscreen: cards, and text on purple.
    static var silk: Color { Color(hex: 0xF6F2FF) }
    /// Borders, shadows, text on silk.
    static var ink: Color { Color(hex: 0x140B26) }
    static var ink2: Color { Color(hex: 0x4C3F6B) }
    static var onBoard: Color { Color(hex: 0xF6F2FF) }
    static var onBoard2: Color { Color(hex: 0xC9BDE8) }
    /// ENIG gold: the one action colour, completed pads, the filled trace.
    static var gold: Color { Color(hex: 0xF2B632) }
    static var onGold: Color { Color(hex: 0x140B26) }
    /// Live / working.
    static var live: Color { Color(hex: 0x22D3EE) }
    static var ok: Color { Color(hex: 0x2BD576) }
    static var danger: Color { Color(hex: 0xFF5A5F) }
    static var off: Color { Color(hex: 0x8C7FB0) }
    static var focus: Color { Color(hex: 0x22D3EE) }
}

// MARK: - Shape, space, motion

enum Radius {
    /// Everything with a border: cards, buttons, inputs.
    static let md: CGFloat = 6
    /// Pads.
    static let pad: CGFloat = 3
}

/// Spacing scale 4, 8, 12, 16, 24, 32, 48.
enum Space {
    static let xxs: CGFloat = 4
    static let xs: CGFloat = 8
    static let s: CGFloat = 12
    static let m: CGFloat = 16
    static let l: CGFloat = 24
    static let xl: CGFloat = 32
    static let xxl: CGFloat = 48
    /// Screen padding on phones.
    static let screen: CGFloat = 16
}

enum Metrics {
    static let border: CGFloat = 2.5
    /// Hard shadow offsets (x = y), zero blur.
    static let cardShadow: CGFloat = 4
    static let controlShadow: CGFloat = 3
    static let touchTarget: CGFloat = 48
    static let buttonHeight: CGFloat = 52
    static let pad: CGFloat = 22
    static let via: CGFloat = 6
    static let trace: CGFloat = 4
    static let focusWidth: CGFloat = 3
}

enum Motion {
    /// The press: 100 ms.
    static let press = Animation.linear(duration: 0.1)
    static let base = Animation.timingCurve(0.2, 0, 0, 1, duration: 0.2)
    /// The trace filling gold behind a completed step.
    static let trace = Animation.timingCurve(0.2, 0, 0, 1, duration: 0.45)
    /// A full blink cycle for "working" lamps: on for half, off for half, no easing between.
    static let blinkSeconds = 1.2
}

// MARK: - Type

/// display / title / label: SF Pro black, expanded, uppercase (the silkscreen legend). body / strong / small: SF Pro.
/// mono: SF Mono for ids, hosts and numbers.
enum TypeStyle {
    case display, title, body, strong, small, label, mono

    var size: CGFloat {
        switch self {
        case .display: 30
        case .title: 20
        case .body, .strong: 16
        case .small: 14
        case .label, .mono: 12
        }
    }

    var lineHeight: CGFloat {
        switch self {
        case .display: 34
        case .title: 24
        case .body, .strong: 22
        case .small: 19
        case .label, .mono: 16
        }
    }

    var weight: Font.Weight {
        switch self {
        case .display, .title: .black
        case .label, .strong: .bold
        case .body, .small, .mono: .regular
        }
    }

    var isDisplayFace: Bool { self == .display || self == .title || self == .label }

    /// The Dynamic Type style each size scales with.
    var textStyle: Font.TextStyle {
        switch self {
        case .display: .largeTitle
        case .title: .title2
        case .body, .strong: .body
        case .small: .subheadline
        case .label: .caption
        case .mono: .caption
        }
    }
}

private struct BoardFont: ViewModifier {
    let style: TypeStyle
    @ScaledMetric private var size: CGFloat
    @ScaledMetric private var line: CGFloat

    init(_ style: TypeStyle) {
        self.style = style
        _size = ScaledMetric(wrappedValue: style.size, relativeTo: style.textStyle)
        _line = ScaledMetric(wrappedValue: style.lineHeight, relativeTo: style.textStyle)
    }

    func body(content: Content) -> some View {
        let base: Font = switch style {
        case .mono: .system(size: size, weight: style.weight, design: .monospaced)
        case _ where style.isDisplayFace: .system(size: size, weight: style.weight).width(.expanded)
        default: .system(size: size, weight: style.weight)
        }
        // SwiftUI has no line height; approximate it with spacing over the face's natural ~1.2x leading.
        let spaced = content.font(base).lineSpacing(max(0, line - size * 1.2))
        if style.isDisplayFace {
            spaced.textCase(.uppercase).tracking(style == .label ? size * 0.08 : 0)
        } else {
            spaced
        }
    }
}

extension View {
    func type(_ style: TypeStyle) -> some View { modifier(BoardFont(style)) }

    /// Solder-mask ground, dark scheme and gold tint for a whole screen.
    func boardScreen() -> some View {
        self
            .background(Color.board.ignoresSafeArea())
            // Inside a NavigationStack the container paints its own background over ours.
            .containerBackground(Color.board, for: .navigation)
            .tint(.gold)
            .preferredColorScheme(.dark)
            .toolbarBackground(Color.boardDeep, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbarColorScheme(.dark, for: .navigationBar)
    }

    /// A zero-blur ink shadow: an ink copy of `shape` drawn behind, offset by `offset` down and right.
    /// (`.shadow` blurs and tints; this is a solid block, as on paper.)
    func hardShadow<S: Shape>(_ shape: S, offset: CGFloat, visible: Bool = true) -> some View {
        background(shape.fill(Color.ink).offset(x: offset, y: offset).opacity(visible ? 1 : 0))
    }

    /// Silk face, 2.5 pt ink border, radius 6.
    func silkFace(fill: Color = .silk, border: Color = .ink) -> some View {
        let shape = RoundedRectangle(cornerRadius: Radius.md)
        return background(fill, in: shape)
            .overlay(shape.strokeBorder(border, lineWidth: Metrics.border))
    }
}

// MARK: - Buttons

/// Every button: a flat fill with an ink border sitting on a 3/3 ink shadow. Pressing pushes the face onto its shadow
/// (offset 3/3, shadow covered) in 100 ms. Disabled: no shadow, 45% ink border, flat silk.
struct BoardButtonStyle: ButtonStyle {
    enum Kind { case primary, secondary, destructive }
    var kind: Kind
    /// Hugs its label, 44 high, small type: a fix inside a card.
    var compact = false

    func makeBody(configuration: Configuration) -> some View {
        BoardButtonBody(kind: kind, compact: compact, configuration: configuration)
    }
}

private struct BoardButtonBody: View {
    let kind: BoardButtonStyle.Kind
    let compact: Bool
    let configuration: ButtonStyleConfiguration
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.isFocused) private var isFocused

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Radius.md)
        let d = Metrics.controlShadow
        let pressed = configuration.isPressed && isEnabled
        configuration.label
            .type(compact ? .small : .strong)
            .fontWeight(.bold)
            .multilineTextAlignment(.center)
            .foregroundStyle(isEnabled ? foreground : Color.ink2)
            .frame(maxWidth: compact ? nil : .infinity, minHeight: compact ? 44 : Metrics.buttonHeight)
            .padding(.horizontal, compact ? Space.s : Space.m)
            .silkFace(fill: isEnabled ? fill : .silk, border: isEnabled ? .ink : .ink.opacity(0.45))
            .offset(x: pressed ? d : 0, y: pressed ? d : 0)
            // After the offset, so the shadow keeps the button's resting place and the face lands on it.
            .hardShadow(shape, offset: d, visible: isEnabled)
            .overlay {
                if isFocused {
                    RoundedRectangle(cornerRadius: Radius.md + 2)
                        .strokeBorder(Color.focus, lineWidth: Metrics.focusWidth)
                        .padding(-(Metrics.focusWidth + 2))
                }
            }
            .contentShape(shape)
            .animation(Motion.press, value: pressed)
            .focusEffectDisabled()
    }

    private var fill: Color {
        switch kind {
        case .primary: .gold
        case .secondary: .silk
        case .destructive: .danger
        }
    }

    private var foreground: Color {
        switch kind {
        case .primary: .onGold
        case .secondary, .destructive: .ink
        }
    }
}

extension ButtonStyle where Self == BoardButtonStyle {
    /// Gold, full width, 52 high. One per screen.
    static var primary: BoardButtonStyle { BoardButtonStyle(kind: .primary) }
    /// Silk, full width.
    static var secondary: BoardButtonStyle { BoardButtonStyle(kind: .secondary) }
    /// Danger fill, full width (Unpair).
    static var destructive: BoardButtonStyle { BoardButtonStyle(kind: .destructive) }
    /// Small gold fix ("Open Settings", "Fix") inside a card.
    static var inlineFix: BoardButtonStyle { BoardButtonStyle(kind: .primary, compact: true) }
    /// Small silk alternative next to an inline fix.
    static var inlineSecondary: BoardButtonStyle { BoardButtonStyle(kind: .secondary, compact: true) }
}

// MARK: - Card

/// Silk, 2.5 pt ink border, radius 6, 4/4 ink shadow, padding 16. Optional label above an optional title.
struct Card<Content: View>: View {
    var label: String?
    var title: String?
    var fill: Color = .silk
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: Space.s) {
            if label != nil || title != nil {
                VStack(alignment: .leading, spacing: Space.xxs) {
                    if let label { Text(label).type(.label).foregroundStyle(.ink2) }
                    if let title { Text(title).type(.title).foregroundStyle(.ink) }
                }
            }
            content
        }
        .padding(Space.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .silkFace(fill: fill)
        // Falls into the screen's 16 pt padding, so faces stay aligned with full-width buttons.
        .hardShadow(RoundedRectangle(cornerRadius: Radius.md), offset: Metrics.cardShadow)
    }
}

/// A 2.5 pt ink rule between rows inside a card (no hairlines).
struct InkRule: View {
    var body: some View { Rectangle().fill(Color.ink).frame(height: 2).padding(.vertical, Space.xxs) }
}

// MARK: - Pad (the lamp)

enum LampState: Equatable {
    case ok, warn, danger, off, working

    var color: Color? {
        switch self {
        case .ok: .ok
        case .warn: .gold
        case .danger: .danger
        case .off: nil
        case .working: .live
        }
    }

    var spoken: String {
        switch self {
        case .ok: "ok"
        case .warn: "needs attention"
        case .danger: "error"
        case .off: "off"
        case .working: "in progress"
        }
    }
}

/// A square pad with a via hole drilled through it (even-odd fill, so the hole shows whatever is behind).
struct PadShape: Shape {
    var via: CGFloat

    func path(in rect: CGRect) -> Path {
        var p = Path(roundedRect: rect, cornerRadius: Radius.pad)
        p.addEllipse(in: CGRect(x: rect.midX - via / 2, y: rect.midY - via / 2, width: via, height: via))
        return p
    }
}

/// The lamp: a pad. Filled = on; outline only = off. `blink` steps it on and off every 0.6 s (no easing) and holds it
/// on under Reduce Motion.
struct Pad: View {
    var fill: Color?
    var blink = false
    var size: CGFloat = Metrics.pad
    /// Outline colour when the pad is off.
    var offStroke: Color = .off
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if blink, fill != nil, !reduceMotion {
            TimelineView(.periodic(from: .now, by: Motion.blinkSeconds / 2)) { ctx in
                let on = Int(ctx.date.timeIntervalSinceReferenceDate / (Motion.blinkSeconds / 2)) % 2 == 0
                face(on: on)
            }
        } else {
            face(on: fill != nil)
        }
    }

    private func face(on: Bool) -> some View {
        let via = max(4, size * Metrics.via / Metrics.pad)
        let ring = max(1.5, Metrics.border * size / Metrics.pad)
        return ZStack {
            PadShape(via: via).fill(on ? (fill ?? .clear) : .clear, style: FillStyle(eoFill: true))
            RoundedRectangle(cornerRadius: Radius.pad).strokeBorder(on ? Color.ink : offStroke, lineWidth: ring)
            Circle().strokeBorder(on ? Color.ink : offStroke, lineWidth: max(1, ring * 0.6)).frame(width: via + 2, height: via + 2)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

extension Pad {
    init(state: LampState, size: CGFloat = Metrics.pad) {
        self.init(fill: state.color, blink: state == .working, size: size)
    }
}

/// Small pad + label + optional value, on the purple board: "PHONEBRIDGE  online".
struct Lamp: View {
    let state: LampState
    let label: String
    var value: String?

    var body: some View {
        HStack(spacing: Space.xs) {
            Pad(state: state, size: 16)
            Text(label).type(.label).foregroundStyle(.onBoard2)
            if let value {
                Text(value).type(.small).foregroundStyle(.onBoard)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(label), \(value ?? state.spoken)")
    }
}

// MARK: - StatusRow

/// Pad + label + value + an optional trailing one-tap fix. Lives on a silk card.
struct StatusRow<Trailing: View>: View {
    let state: LampState
    let label: String
    var value: String?
    @ViewBuilder var trailing: Trailing

    var body: some View {
        HStack(spacing: Space.s) {
            Pad(state: state)
            VStack(alignment: .leading, spacing: 2) {
                Text(label).type(.strong).foregroundStyle(.ink)
                if let value { Text(value).type(.small).foregroundStyle(.ink2).fixedSize(horizontal: false, vertical: true) }
            }
            .accessibilityElement(children: .combine)
            .accessibilityValue(state.spoken)
            Spacer(minLength: Space.xs)
            trailing
        }
        .frame(minHeight: Metrics.touchTarget)
    }
}

extension StatusRow where Trailing == EmptyView {
    init(state: LampState, label: String, value: String? = nil) {
        self.init(state: state, label: label, value: value) { EmptyView() }
    }
}

// MARK: - Checklist: the trace

/// done = solid gold pad; current = needs the user (cyan pad blinks, its card and action shown); waiting = the app is
/// watching for it to finish (same, action still shown); upcoming = outline pad.
enum ChecklistPhase: Equatable {
    case done, current, waiting, upcoming

    var spoken: String {
        switch self {
        case .done: "done"
        case .current: "needs you"
        case .waiting: "in progress"
        case .upcoming: "not yet"
        }
    }

    /// The step is raised as a silk card holding its detail and action.
    var isOpen: Bool { self == .current || self == .waiting }
}

extension ContainerValues {
    @Entry var checklistPhase: ChecklistPhase = .upcoming
}

/// One step of the setup Checklist. Done and upcoming steps are silkscreen text on the board; the open step is a silk
/// card with its one action. The Checklist draws the pad and trace beside it.
struct ChecklistStep<Action: View>: View {
    typealias Phase = ChecklistPhase

    let phase: Phase
    let title: String
    var detail: String?
    var value: String?
    @ViewBuilder var action: Action

    var body: some View {
        Group {
            if phase.isOpen {
                Card {
                    VStack(alignment: .leading, spacing: Space.xs) {
                        Text(title).type(.strong).foregroundStyle(.ink)
                            .frame(minHeight: Metrics.pad)
                        if let detail {
                            Text(detail).type(.small).foregroundStyle(.ink2).fixedSize(horizontal: false, vertical: true)
                        }
                        action.padding(.top, Space.xxs)
                    }
                }
            } else {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).type(phase == .done ? .strong : .body)
                        .foregroundStyle(phase == .upcoming ? .onBoard2 : .onBoard)
                        .frame(minHeight: Metrics.pad)
                    if let value, phase == .done {
                        Text(value).type(.mono).foregroundStyle(.onBoard2)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.bottom, Space.l)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("\(title), \(phase.spoken)")
        .containerValue(\.checklistPhase, phase)
    }
}

extension ChecklistStep where Action == EmptyView {
    init(phase: Phase, title: String, detail: String? = nil, value: String? = nil) {
        self.init(phase: phase, title: title, detail: detail, value: value) { EmptyView() }
    }
}

/// The signature: steps hang off a vertical copper trace on the purple board. Each step has a square pad with a via;
/// the trace out of a pad fills gold once that step is done.
struct Checklist<Content: View>: View {
    var label: String = "Setup"
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: Space.s) {
            Text(label).type(.label).foregroundStyle(.onBoard2)
            VStack(alignment: .leading, spacing: 0) {
                Group(subviews: content) { steps in
                    ForEach(Array(steps.enumerated()), id: \.offset) { i, step in
                        let phase = step.containerValues.checklistPhase
                        HStack(alignment: .top, spacing: Space.m) {
                            rail(phase: phase,
                                 incoming: i > 0 ? steps[i - 1].containerValues.checklistPhase == .done : nil,
                                 outgoing: i < steps.count - 1 ? phase == .done : nil)
                            step
                        }
                        .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
    }

    /// Trace in (from the previous pad), the pad, trace out (to the next pad). `nil` = no trace on that side.
    private func rail(phase: ChecklistPhase, incoming: Bool?, outgoing: Bool?) -> some View {
        // An open step's pad lines up with its card's title (card padding + border).
        let padTop = phase.isOpen ? Space.m + Metrics.border : 0
        return VStack(spacing: 0) {
            TraceSegment(filled: incoming ?? false).frame(height: padTop).opacity(incoming == nil ? 0 : 1)
            Pad(fill: phase == .done ? .gold : (phase.isOpen ? .live : nil), blink: phase.isOpen, offStroke: .onBoard2)
            TraceSegment(filled: outgoing ?? false).frame(maxHeight: .infinity).opacity(outgoing == nil ? 0 : 1)
        }
        .frame(width: Metrics.pad)
        .animation(Motion.base, value: phase)
    }
}

/// A 4 pt run of copper under the mask (deep purple) that fills gold from the top down.
struct TraceSegment: View {
    let filled: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack(alignment: .top) {
            Rectangle().fill(Color.boardDeep)
            Rectangle().fill(Color.gold).scaleEffect(x: 1, y: filled ? 1 : 0, anchor: .top)
        }
        .frame(width: Metrics.trace)
        .animation(reduceMotion ? nil : Motion.trace, value: filled)
        .accessibilityHidden(true)
    }
}

// MARK: - Inputs

/// Silk field, 2.5 pt ink border, radius 6, 3/3 ink shadow.
struct BoardFieldStyle: ViewModifier {
    func body(content: Content) -> some View {
        content
            .padding(Space.s)
            .frame(minHeight: Metrics.touchTarget)
            .silkFace()
            .hardShadow(RoundedRectangle(cornerRadius: Radius.md), offset: Metrics.controlShadow)
    }
}

extension View {
    func boardField() -> some View { modifier(BoardFieldStyle()) }
}
