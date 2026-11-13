import SwiftUI

// "Console" design system for iOS: design/system.md, values from design/tokens.json (dark only).
// Change a value in tokens.json first, then here, in web/src/styles.css and in the Android Theme.kt.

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
    static var ground: Color { Color(hex: 0x0F172A) }
    static var surface: Color { Color(hex: 0x151D36) }
    static var surface2: Color { Color(hex: 0x1C2546) }
    static var line: Color { Color(hex: 0x2A3459) }
    static var ink: Color { Color(hex: 0xE8EAF6) }
    static var ink2: Color { Color(hex: 0x9BA3C4) }
    static var accent: Color { Color(hex: 0x22D3EE) }
    static var onAccent: Color { Color(hex: 0x0F172A) }
    static var board: Color { Color(hex: 0xA78BFA) }
    static var ok: Color { Color(hex: 0x34D399) }
    static var warn: Color { Color(hex: 0xFBBF24) }
    static var danger: Color { Color(hex: 0xF87171) }
    static var onDanger: Color { Color(hex: 0x0F172A) }
    static var lampOff: Color { Color(hex: 0x4A5375) }
    static var focus: Color { Color(hex: 0x22D3EE) }
    static var qrTile: Color { .white }
}

extension ShapeStyle where Self == LinearGradient {
    /// Only on the pairing hero and the "Ready" screen. 135° = top-leading to bottom-trailing.
    static var brandGradient: LinearGradient {
        LinearGradient(colors: [Color(hex: 0x312E81), Color(hex: 0x0F172A)], startPoint: .topLeading, endPoint: .bottomTrailing)
    }
}

// MARK: - Shape, space, motion

enum Radius {
    static let sm: CGFloat = 8
    static let md: CGFloat = 12
    static let lg: CGFloat = 20
    static let pill: CGFloat = 999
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
    static let touchTarget: CGFloat = 48
    static let buttonHeight: CGFloat = 52
    static let lamp: CGFloat = 10
}

enum Motion {
    static let fast = Animation.timingCurve(0.2, 0, 0, 1, duration: 0.15)
    static let base = Animation.timingCurve(0.2, 0, 0, 1, duration: 0.2)
    static let pulseSeconds = 1.6
}

// MARK: - Type

/// display / title / body / small (SF Pro), legend (SF Pro condensed, semibold, uppercase, tracked), mono (SF Mono).
enum TypeStyle {
    case display, title, body, small, legend, mono

    var size: CGFloat {
        switch self {
        case .display: 32
        case .title: 22
        case .body: 16
        case .small: 14
        case .legend: 12
        case .mono: 13
        }
    }

    var lineHeight: CGFloat {
        switch self {
        case .display: 38
        case .title: 28
        case .body: 24
        case .small: 20
        case .legend: 16
        case .mono: 18
        }
    }

    var weight: Font.Weight {
        switch self {
        case .display, .title, .legend: .semibold
        case .body, .small, .mono: .regular
        }
    }

    /// The Dynamic Type style each size scales with.
    var textStyle: Font.TextStyle {
        switch self {
        case .display: .largeTitle
        case .title: .title2
        case .body: .body
        case .small: .subheadline
        case .legend: .caption
        case .mono: .footnote
        }
    }
}

private struct ConsoleFont: ViewModifier {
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
        case .legend: .system(size: size, weight: style.weight).width(.condensed)
        default: .system(size: size, weight: style.weight)
        }
        // SwiftUI has no line height; approximate it with spacing over the face's natural ~1.2× leading.
        let spaced = content.font(base).lineSpacing(max(0, line - size * 1.2))
        if style == .legend {
            spaced.textCase(.uppercase).tracking(size * 0.08)
        } else {
            spaced
        }
    }
}

extension View {
    func type(_ style: TypeStyle) -> some View { modifier(ConsoleFont(style)) }

    /// Ground background, dark scheme and accent tint for a whole screen.
    func consoleScreen() -> some View {
        self
            .background(Color.ground.ignoresSafeArea())
            // Inside a NavigationStack the container paints its own background over ours.
            .containerBackground(Color.ground, for: .navigation)
            .tint(.accent)
            .preferredColorScheme(.dark)
            .toolbarBackground(Color.ground, for: .navigationBar)
            .toolbarColorScheme(.dark, for: .navigationBar)
    }
}

// MARK: - Buttons

/// Filled accent, one per screen, full width, 52 high.
struct PrimaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .type(.body)
            .fontWeight(.semibold)
            .foregroundStyle(isEnabled ? .onAccent : .ink2)
            .frame(maxWidth: .infinity, minHeight: Metrics.buttonHeight)
            .padding(.horizontal, Space.m)
            .background(isEnabled ? Color.accent : Color.surface2, in: RoundedRectangle(cornerRadius: Radius.md))
            .opacity(configuration.isPressed ? 0.8 : 1)
            .contentShape(RoundedRectangle(cornerRadius: Radius.md))
            .animation(Motion.fast, value: configuration.isPressed)
    }
}

/// Transparent with a 1 px line border.
struct SecondaryButtonStyle: ButtonStyle {
    var compact = false
    var role: Color = .ink
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .type(compact ? .small : .body)
            .fontWeight(.semibold)
            .foregroundStyle(isEnabled ? role : .ink2)
            .frame(maxWidth: compact ? nil : .infinity, minHeight: compact ? Metrics.touchTarget - 8 : Metrics.buttonHeight)
            .padding(.horizontal, compact ? Space.s : Space.m)
            .background(configuration.isPressed ? Color.surface2 : .clear, in: RoundedRectangle(cornerRadius: Radius.md))
            .overlay(RoundedRectangle(cornerRadius: Radius.md).strokeBorder(Color.line, lineWidth: 1))
            .contentShape(RoundedRectangle(cornerRadius: Radius.md))
            .animation(Motion.fast, value: configuration.isPressed)
    }
}

extension ButtonStyle where Self == PrimaryButtonStyle {
    static var primary: PrimaryButtonStyle { PrimaryButtonStyle() }
}

extension ButtonStyle where Self == SecondaryButtonStyle {
    static var secondary: SecondaryButtonStyle { SecondaryButtonStyle() }
    /// Small inline fix ("Fix", "Resume") at the end of a StatusRow.
    static var inlineFix: SecondaryButtonStyle { SecondaryButtonStyle(compact: true, role: .accent) }
    static var destructive: SecondaryButtonStyle { SecondaryButtonStyle(role: .danger) }
}

// MARK: - Card

/// `surface`, 1 px `line` border, radius lg, padding 16. Optional legend above an optional title.
struct Card<Content: View>: View {
    var legend: String?
    var title: String?
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: Space.s) {
            if legend != nil || title != nil {
                VStack(alignment: .leading, spacing: Space.xxs) {
                    if let legend { Text(legend).type(.legend).foregroundStyle(.ink2) }
                    if let title { Text(title).type(.title).foregroundStyle(.ink) }
                }
            }
            content
        }
        .padding(Space.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.surface, in: RoundedRectangle(cornerRadius: Radius.lg))
        .overlay(RoundedRectangle(cornerRadius: Radius.lg).strokeBorder(Color.line, lineWidth: 1))
    }
}

// MARK: - Lamp

enum LampState: Equatable {
    case ok, warn, danger, off, working

    var color: Color {
        switch self {
        case .ok: .ok
        case .warn: .warn
        case .danger: .danger
        case .off: .lampOff
        case .working: .accent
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

/// The 10 pt indicator dot. Pulses (1.6 s) only while `working`, and not at all with Reduce Motion.
struct LampDot: View {
    let state: LampState
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var dim = false

    var body: some View {
        Circle()
            .fill(state.color)
            .frame(width: Metrics.lamp, height: Metrics.lamp)
            .opacity(pulsing && dim ? 0.35 : 1)
            .animation(pulsing ? .easeInOut(duration: Motion.pulseSeconds / 2).repeatForever(autoreverses: true) : Motion.base,
                       value: dim)
            .animation(Motion.base, value: state)
            .onAppear { dim = pulsing }
            .onChange(of: pulsing) { _, on in dim = on }
            .accessibilityHidden(true)
    }

    private var pulsing: Bool { state == .working && !reduceMotion }
}

/// Dot + legend + optional value: "BOARD · online".
struct Lamp: View {
    let state: LampState
    let legend: String
    var value: String?

    var body: some View {
        HStack(spacing: Space.xs) {
            LampDot(state: state)
            Text(legend).type(.legend).foregroundStyle(.ink2)
            if let value {
                Text(value).type(.small).foregroundStyle(.ink)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(legend), \(value ?? state.spoken)")
    }
}

// MARK: - StatusRow

/// Lamp + label + value + an optional trailing one-tap fix.
struct StatusRow<Trailing: View>: View {
    let state: LampState
    let label: String
    var value: String?
    @ViewBuilder var trailing: Trailing

    var body: some View {
        HStack(spacing: Space.s) {
            LampDot(state: state)
            VStack(alignment: .leading, spacing: 2) {
                Text(label).type(.body).foregroundStyle(.ink)
                if let value { Text(value).type(.small).foregroundStyle(.ink2) }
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

// MARK: - Checklist

/// done = ticked (ok lamp); current = needs the user (warn lamp, action shown); waiting = the app is watching for it
/// to finish (pulsing lamp, action still shown); upcoming = later step (off lamp).
enum ChecklistPhase: Equatable { case done, current, waiting, upcoming }

/// One step of the setup Checklist. It ticks itself (`ok`) when done; the current step shows its one action inline.
struct ChecklistStep<Action: View>: View {
    typealias Phase = ChecklistPhase

    let phase: Phase
    let title: String
    var detail: String?
    var value: String?
    @ViewBuilder var action: Action

    var body: some View {
        HStack(alignment: .top, spacing: Space.s) {
            marker.padding(.top, 7)
            VStack(alignment: .leading, spacing: Space.xs) {
                Text(title).type(.body).fontWeight(phase == .current ? .semibold : .regular)
                    .foregroundStyle(phase == .upcoming ? .ink2 : .ink)
                if let value, phase == .done {
                    Text(value).type(.small).foregroundStyle(.ink2)
                }
                if phase == .current || phase == .waiting {
                    if let detail { Text(detail).type(.small).foregroundStyle(.ink2).fixedSize(horizontal: false, vertical: true) }
                    action
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, Space.s)
        .frame(minHeight: Metrics.touchTarget)
        .animation(Motion.base, value: phase)
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private var marker: some View {
        switch phase {
        case .done: LampDot(state: .ok)
        case .current: LampDot(state: .warn)
        case .waiting: LampDot(state: .working)
        case .upcoming: LampDot(state: .off)
        }
    }
}

extension ChecklistStep where Action == EmptyView {
    init(phase: Phase, title: String, detail: String? = nil, value: String? = nil) {
        self.init(phase: phase, title: title, detail: detail, value: value) { EmptyView() }
    }
}

/// A Card holding ChecklistSteps separated by 1 px lines.
struct Checklist<Content: View>: View {
    var legend: String = "Setup"
    @ViewBuilder var content: Content

    var body: some View {
        Card(legend: legend) {
            VStack(alignment: .leading, spacing: 0) {
                Group(subviews: content) { steps in
                    ForEach(Array(steps.enumerated()), id: \.offset) { i, step in
                        if i > 0 { Rectangle().fill(Color.line).frame(height: 1) }
                        step
                    }
                }
            }
        }
    }
}

// MARK: - Inputs

/// `surface2` field, radius sm, 1 px line.
struct ConsoleFieldStyle: ViewModifier {
    func body(content: Content) -> some View {
        content
            .padding(Space.s)
            .frame(minHeight: Metrics.touchTarget)
            .background(Color.surface2, in: RoundedRectangle(cornerRadius: Radius.sm))
            .overlay(RoundedRectangle(cornerRadius: Radius.sm).strokeBorder(Color.line, lineWidth: 1))
    }
}

extension View {
    func consoleField() -> some View { modifier(ConsoleFieldStyle()) }
}
