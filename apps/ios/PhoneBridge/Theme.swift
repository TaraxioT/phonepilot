import SwiftUI
import UIKit

// Neo for iPhone: design/system.md, values from design/tokens.json (color.light / color.dark, type.scale, space, radius,
// border, shadow, size, motion, statusDot, led). One system for the computer and both phone apps; it replaces "Board".
// The loud idea: the status dot is the Clicker's light (same colour, same motion, same meaning) and the stamp is the
// Clicker's ✓/✗. Everything else stays quiet: white or near-black surfaces, ink outlines, hard zero-blur shadows.
// Change a value in tokens.json first, then here, web/src/styles.css and the Android Theme.kt.

// MARK: - Colour roles (light / dark through the trait collection)

extension Color {
    /// `0xRRGGBB`
    init(hex: UInt32, alpha: Double = 1) {
        self.init(.sRGB, red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255,
                  blue: Double(hex & 0xFF) / 255, opacity: alpha)
    }

    /// A role with a light and a dark value.
    init(light: UInt32, dark: UInt32) {
        self.init(uiColor: UIColor { t in
            let hex = t.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255,
                           blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
        })
    }
}

enum Neo {
    static let canvas = Color(light: 0xE8EBF1, dark: 0x0C0E13)
    static let surface = Color(light: 0xFFFFFF, dark: 0x161922)
    static let surfaceSunken = Color(light: 0xF3F5F8, dark: 0x10131A)
    static let surfaceSelected = Color(light: 0xDCE5FF, dark: 0x1C2849)
    static let ink = Color(light: 0x111318, dark: 0xEEF1F7)
    static let inkMuted = Color(light: 0x4A5061, dark: 0xAAB2C3)
    static let inkSubtle = Color(light: 0x5D6476, dark: 0x8D95A8)
    static let border = Color(light: 0x111318, dark: 0xC3C9D6)
    static let shadow = Color(light: 0x111318, dark: 0x4A5163)
    static let focus = Color(light: 0x2563EB, dark: 0x8AB4FF)
    static let accent = Color(hex: 0x2563EB)
    static let onAccent = Color.white
    static let accentPressed = Color(hex: 0x1D4FD0)
    static let accentText = Color(light: 0x1D4ED8, dark: 0x8AB4FF)
    static let success = Color(hex: 0x2BD576)
    static let successText = Color(light: 0x0A7A3C, dark: 0x2BD576)
    static let working = Color(hex: 0x22D3EE)
    static let workingText = Color(light: 0x0B6E85, dark: 0x22D3EE)
    static let warning = Color(hex: 0xF2B632)
    static let warningText = Color(light: 0x8A5800, dark: 0xF2B632)
    static let danger = Color(hex: 0xFF5A5F)
    static let dangerText = Color(light: 0xC21F2C, dark: 0xFF7378)
    static let switching = Color(hex: 0xA855F7)
    static let switchingText = Color(light: 0x7A2BC9, dark: 0xC084FC)
    static let neutral = Color(light: 0x9AA0AE, dark: 0x565D6E)
    /// Text and glyphs on every signal fill (always ink-dark).
    static let onSignal = Color(light: 0x111318, dark: 0x0C0E13)
    static let onNeutral = Color(light: 0x111318, dark: 0xEEF1F7)
    static let screenBackdrop = Color(light: 0x0B0D12, dark: 0x05060A)
    static let tapMarker = Color(hex: 0x22D3EE)
}

// MARK: - Space, radius, border, shadow, size, motion

enum Space {
    static let s1: CGFloat = 2, s2: CGFloat = 4, s3: CGFloat = 8, s4: CGFloat = 12, s5: CGFloat = 16
    static let s6: CGFloat = 20, s7: CGFloat = 24, s8: CGFloat = 32, s10: CGFloat = 48
    /// Gutter: 16 compact, 24 large.
    static let gutter: CGFloat = 16
    static let gutterLarge: CGFloat = 24
}

enum Radius {
    static let xs: CGFloat = 4, sm: CGFloat = 8, md: CGFloat = 12, sheet: CGFloat = 20
}

enum Border {
    static let thin: CGFloat = 1.5, regular: CGFloat = 2, strong: CGFloat = 2.5, focus: CGFloat = 3
}

enum Shadow {
    static let sm: CGFloat = 2, md: CGFloat = 3, lg: CGFloat = 4, xl: CGFloat = 6
}

enum Size {
    static let touchTarget: CGFloat = 48
    static let buttonSm: CGFloat = 36, buttonMd: CGFloat = 44, buttonLg: CGFloat = 52
    static let stamp: CGFloat = 20, stampLarge: CGFloat = 28
    static let dot: CGFloat = 12, dotLarge: CGFloat = 16
    static let glyphCard: CGFloat = 24, glyphHero: CGFloat = 48
}

enum Motion {
    static let standard = Animation.timingCurve(0.2, 0, 0, 1, duration: 0.2)
    static let press = Animation.timingCurve(0.2, 0, 0, 1, duration: 0.09)
    static let release = Animation.timingCurve(0.16, 1, 0.3, 1, duration: 0.14)
    /// stepStamp: 160 ms, accelerating into the landing.
    static let stamp = Animation.timingCurve(0.6, 0, 0.9, 0.4, duration: 0.16)
    static let insert = Animation.timingCurve(0.16, 1, 0.3, 1, duration: 0.22)
    static let fast = Animation.linear(duration: 0.12)
}

// MARK: - Type

/// type.scale: display/title/label use SF Pro black expanded (label uppercase, +0.08 em); the rest SF Pro; mono SF Mono.
enum NeoType {
    case display, title, heading, body, bodyStrong, message, small, smallStrong, caption, label, mono

    var size: CGFloat {
        switch self {
        case .display: 32
        case .title: 22
        case .heading: 17
        case .body, .bodyStrong: 16
        case .message: 15
        case .small, .smallStrong: 14
        case .caption, .mono: 12
        case .label: 11
        }
    }

    var line: CGFloat {
        switch self {
        case .display: 36
        case .title: 28
        case .heading: 22
        case .body, .bodyStrong: 23
        case .message: 21
        case .small, .smallStrong: 20
        case .caption, .mono: 16
        case .label: 14
        }
    }

    var weight: Font.Weight {
        switch self {
        case .display, .title, .label: .black
        case .heading, .bodyStrong, .smallStrong: .bold
        case .caption, .mono: .medium
        case .body, .message, .small: .regular
        }
    }

    var textStyle: Font.TextStyle {
        switch self {
        case .display: .largeTitle
        case .title: .title2
        case .heading: .headline
        case .body, .bodyStrong, .message: .body
        case .small, .smallStrong: .subheadline
        case .caption, .mono: .caption
        case .label: .caption2
        }
    }

    var isDisplayFace: Bool { self == .display || self == .title || self == .label }
}

private struct NeoFont: ViewModifier {
    let style: NeoType
    @ScaledMetric private var size: CGFloat
    @ScaledMetric private var line: CGFloat

    init(_ style: NeoType) {
        self.style = style
        _size = ScaledMetric(wrappedValue: style.size, relativeTo: style.textStyle)
        _line = ScaledMetric(wrappedValue: style.line, relativeTo: style.textStyle)
    }

    func body(content: Content) -> some View {
        let font: Font = switch style {
        case .mono: .system(size: size, weight: style.weight, design: .monospaced)
        case _ where style.isDisplayFace: .system(size: size, weight: style.weight).width(.expanded)
        default: .system(size: size, weight: style.weight)
        }
        let spaced = content.font(font).lineSpacing(max(0, line - size * 1.2))
        return Group {
            switch style {
            case .label: spaced.textCase(.uppercase).tracking(size * 0.08)
            case .display: spaced.tracking(size * -0.01)
            default: spaced
            }
        }
    }
}

extension View {
    func neo(_ style: NeoType) -> some View { modifier(NeoFont(style)) }

    /// Canvas behind everything (under the safe areas too), accent tint.
    func neoScreen() -> some View {
        self
            .background(Neo.canvas.ignoresSafeArea())
            .containerBackground(Neo.canvas, for: .navigation)
            .tint(Neo.accent)
    }

    /// A zero-blur shadow: a copy of `shape` in the shadow colour, offset down and right.
    func hardShadow<S: Shape>(_ shape: S, offset: CGFloat, visible: Bool = true) -> some View {
        background(shape.fill(Neo.shadow).offset(x: offset, y: offset).opacity(visible ? 1 : 0))
    }

    /// Fill + border in one shape.
    func face<S: InsettableShape>(_ shape: S, fill: Color, border: Color = Neo.border, width: CGFloat = Border.regular) -> some View {
        background(fill, in: shape).overlay(shape.strokeBorder(border, lineWidth: width))
    }
}

// MARK: - Haptics (design/system.md § iPhone)

@MainActor enum Haptics {
    static func primary() { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
    static func stepDone() { UIImpactFeedbackGenerator(style: .rigid).impactOccurred() }
    static func success() { UINotificationFeedbackGenerator().notificationOccurred(.success) }
    static func failure() { UINotificationFeedbackGenerator().notificationOccurred(.error) }
    static func selection() { UISelectionFeedbackGenerator().selectionChanged() }
}

// MARK: - Buttons

/// Primary (accent), secondary (surface), danger, ghost. Ink border on a hard shadow; pressing pushes the face into its
/// shadow. Disabled: sunken fill, subtle text and border, no shadow.
struct NeoButtonStyle: ButtonStyle {
    enum Kind { case primary, secondary, danger, ghost }
    enum Height { case sm, md, lg }
    var kind: Kind
    var height: Height = .lg
    /// Full width (phone primary actions) or hugging the label.
    var fill = true

    func makeBody(configuration: Configuration) -> some View {
        NeoButtonBody(style: self, configuration: configuration)
    }
}

private struct NeoButtonBody: View {
    let style: NeoButtonStyle
    let configuration: ButtonStyleConfiguration
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Radius.sm)
        let pressed = configuration.isPressed && isEnabled
        let d = style.kind == .ghost ? 0 : Shadow.md
        let h: CGFloat = switch style.height { case .sm: Size.buttonSm; case .md: Size.buttonMd; case .lg: Size.buttonLg }
        configuration.label
            .neo(style.height == .sm ? .smallStrong : .bodyStrong)
            .multilineTextAlignment(.center)
            .foregroundStyle(isEnabled ? foreground : Neo.inkSubtle)
            .frame(maxWidth: style.fill ? .infinity : nil, minHeight: h)
            .padding(.horizontal, style.height == .sm ? Space.s4 : Space.s5)
            .background {
                if style.kind != .ghost {
                    shape.fill(isEnabled ? (pressed && style.kind == .primary ? Neo.accentPressed : fill) : Neo.surfaceSunken)
                    shape.strokeBorder(isEnabled ? Neo.border : Neo.inkSubtle, lineWidth: Border.regular)
                }
            }
            .offset(x: pressed ? d : 0, y: pressed ? d : 0)
            .hardShadow(shape, offset: d, visible: isEnabled && style.kind != .ghost)
            .frame(minHeight: Size.touchTarget)
            .contentShape(Rectangle())
            .animation(reduceMotion ? nil : (pressed ? Motion.press : Motion.release), value: pressed)
    }

    private var fill: Color {
        switch style.kind {
        case .primary: Neo.accent
        case .secondary, .ghost: Neo.surface
        case .danger: Neo.danger
        }
    }

    private var foreground: Color {
        switch style.kind {
        case .primary: Neo.onAccent
        case .secondary: Neo.ink
        case .danger: Neo.onSignal
        case .ghost: Neo.accentText
        }
    }
}

extension ButtonStyle where Self == NeoButtonStyle {
    static var primary: NeoButtonStyle { NeoButtonStyle(kind: .primary) }
    static var secondary: NeoButtonStyle { NeoButtonStyle(kind: .secondary) }
    static var danger: NeoButtonStyle { NeoButtonStyle(kind: .danger) }
    static var ghost: NeoButtonStyle { NeoButtonStyle(kind: .ghost, height: .md, fill: false) }
    static var secondarySmall: NeoButtonStyle { NeoButtonStyle(kind: .secondary, height: .sm, fill: false) }
    static var primarySmall: NeoButtonStyle { NeoButtonStyle(kind: .primary, height: .sm, fill: false) }
}

// MARK: - Card

/// surface, strong border, radius md, lg shadow, padding 16; header row: label left, optional trailing view right.
struct Card<Trailing: View, Content: View>: View {
    var label: String?
    @ViewBuilder var trailing: Trailing
    @ViewBuilder var content: Content

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Radius.md)
        VStack(alignment: .leading, spacing: Space.s4) {
            if let label {
                HStack {
                    Text(label).neo(.label).foregroundStyle(Neo.inkMuted).accessibilityAddTraits(.isHeader)
                    Spacer(minLength: Space.s3)
                    trailing
                }
            }
            content
        }
        .padding(Space.s5)
        .frame(maxWidth: .infinity, alignment: .leading)
        .face(shape, fill: Neo.surface, width: Border.strong)
        .hardShadow(shape, offset: Shadow.lg)
        .padding(.trailing, Shadow.lg)
    }
}

extension Card where Trailing == EmptyView {
    init(label: String? = nil, @ViewBuilder content: () -> Content) {
        self.init(label: label, trailing: { EmptyView() }, content: content)
    }
}

/// A thin divider inside a card.
struct CardRule: View {
    var body: some View { Rectangle().fill(Neo.border.opacity(0.25)).frame(height: Border.thin) }
}

// MARK: - Status dot (the Clicker's light)

/// statusDot.states, with the LED pattern of its state mapped to opacity in [0.35, 1].
enum DotState: Equatable {
    case offline, ready, working, attaching, connecting, switching, needsYou, error

    var color: Color {
        switch self {
        case .offline: Neo.neutral
        case .ready: Neo.success
        case .working: Neo.working
        case .attaching: Neo.accent
        case .connecting, .needsYou: Neo.warning
        case .switching: Neo.switching
        case .error: Neo.danger
        }
    }

    /// Opacity at time `t` seconds (led.patterns).
    func level(at t: Double) -> Double {
        let raw: Double = switch self {
        case .attaching: 0.08 + 0.92 * (0.5 - 0.5 * cos(2 * .pi * t.truncatingRemainder(dividingBy: 3) / 3))
        case .connecting: max(0, 1 - t.truncatingRemainder(dividingBy: 1) / 0.4)
        case .switching: { let p = t.truncatingRemainder(dividingBy: 0.6) / 0.6; return p < 0.5 ? p * 2 : (1 - p) * 2 }()
        default: 1
        }
        return 0.35 + 0.65 * raw
    }

    var animates: Bool { self == .attaching || self == .connecting || self == .switching }
}

struct StatusDot: View {
    var state: DotState
    var size: CGFloat = Size.dot
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Group {
            if state.animates && !reduceMotion {
                TimelineView(.animation(minimumInterval: 1 / 30)) { ctx in
                    dot(state.level(at: ctx.date.timeIntervalSinceReferenceDate))
                }
            } else {
                dot(1)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    private func dot(_ level: Double) -> some View {
        Circle().fill(state.color.opacity(level)).overlay(Circle().strokeBorder(Neo.border, lineWidth: Border.regular))
    }
}

// MARK: - Stamp (the Clicker's ✓/✗)

enum StampState: Equatable {
    case pending, current, done, failed, needsYou, skipped

    var fill: Color {
        switch self {
        case .pending: Neo.surface
        case .current: Neo.working
        case .done: Neo.success
        case .failed: Neo.danger
        case .needsYou: Neo.warning
        case .skipped: Neo.neutral
        }
    }

    var spoken: String {
        switch self {
        case .pending: "not yet"
        case .current: "in progress"
        case .done: "done"
        case .failed: "failed"
        case .needsYou: "needs you"
        case .skipped: "not needed"
        }
    }
}

/// Square, radius xs, 2 border; done/failed land with stepStamp (scale 1.6 → 1, −8° → 0) and a small shadow.
struct Stamp: View {
    var state: StampState
    var size: CGFloat = Size.stamp
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var landed = true

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Radius.xs)
        let lands = state == .done || state == .failed
        ZStack {
            shape.fill(state.fill)
            shape.strokeBorder(Neo.border, lineWidth: Border.regular)
            glyph.stroke(state == .skipped ? Neo.onNeutral : Neo.onSignal,
                         style: StrokeStyle(lineWidth: max(2, size / 10), lineCap: .round, lineJoin: .round))
                .padding(size * 0.26)
        }
        .frame(width: size, height: size)
        .scaleEffect(landed ? 1 : 1.6)
        .rotationEffect(.degrees(landed ? 0 : -8))
        .opacity(landed ? 1 : 0)
        .hardShadow(shape, offset: Shadow.sm, visible: lands && landed)
        .onChange(of: state) { _, new in
            guard new == .done || new == .failed, !reduceMotion else { return }
            landed = false
            withAnimation(Motion.stamp) { landed = true }
        }
        .accessibilityHidden(true)
    }

    private var glyph: Path {
        Path { p in
            let u = size * 0.48
            switch state {
            case .done:
                p.move(to: CGPoint(x: 0, y: u * 0.55)); p.addLine(to: CGPoint(x: u * 0.38, y: u * 0.9)); p.addLine(to: CGPoint(x: u, y: u * 0.1))
            case .failed:
                p.move(to: .zero); p.addLine(to: CGPoint(x: u, y: u)); p.move(to: CGPoint(x: u, y: 0)); p.addLine(to: CGPoint(x: 0, y: u))
            case .needsYou:
                p.move(to: CGPoint(x: u / 2, y: 0)); p.addLine(to: CGPoint(x: u / 2, y: u * 0.6))
                p.move(to: CGPoint(x: u / 2, y: u * 0.95)); p.addLine(to: CGPoint(x: u / 2, y: u))
            case .skipped:
                p.move(to: CGPoint(x: 0, y: u / 2)); p.addLine(to: CGPoint(x: u, y: u / 2))
            case .pending, .current:
                break
            }
        }
    }
}

// MARK: - Step list (setup)

struct StepRow: Identifiable {
    let id: String
    var title: String
    var detail: String?
    var state: StampState
}

/// Stamps joined by a 2.5 line: border colour up to the current step, neutral after it. Each row may carry an action.
struct StepList<Action: View>: View {
    let steps: [StepRow]
    @ViewBuilder var action: (StepRow) -> Action

    var body: some View {
        let current = steps.firstIndex { $0.state != .done && $0.state != .skipped } ?? steps.count
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(steps.enumerated()), id: \.element.id) { i, step in
                HStack(alignment: .top, spacing: Space.s4) {
                    VStack(spacing: 0) {
                        Stamp(state: step.state, size: Size.stampLarge)
                        if i < steps.count - 1 {
                            Rectangle().fill(i < current ? Neo.border : Neo.neutral)
                                .frame(width: Border.strong).frame(minHeight: Space.s5, maxHeight: .infinity)
                        }
                    }
                    VStack(alignment: .leading, spacing: Space.s2) {
                        Text(step.title).neo(.heading).foregroundStyle(step.state == .pending ? Neo.inkMuted : Neo.ink)
                            .frame(minHeight: Size.stampLarge, alignment: .center)
                        if let d = step.detail {
                            Text(d).neo(.small).foregroundStyle(step.state == .failed ? Neo.dangerText : Neo.inkMuted)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        action(step)
                    }
                    .padding(.bottom, i < steps.count - 1 ? Space.s5 : 0)
                    Spacer(minLength: 0)
                }
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityElement(children: .combine)
                .accessibilityLabel("\(step.title), \(step.state.spoken)")
            }
        }
    }
}

// MARK: - The Clicker glyph (design/system.md § The Clicker glyph)

enum ClickerGlyphState { case base, attached, elsewhere, none }

struct ClickerGlyph: View {
    var state: ClickerGlyphState
    var size: CGFloat = 24
    var body: some View {
        ZStack {
            ClickerGlyphStrokes(state: state)
                .stroke(style: StrokeStyle(lineWidth: size / 12, lineCap: .round, lineJoin: .round))
            if state == .attached { ClickerGlyphLitScreen().fill() }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

private struct ClickerGlyphStrokes: Shape {
    var state: ClickerGlyphState
    func path(in r: CGRect) -> Path {
        let s = r.width / 24
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: r.minX + x * s, y: r.minY + y * s) }
        func box(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat) -> CGRect {
            CGRect(x: r.minX + x * s, y: r.minY + y * s, width: w * s, height: h * s)
        }
        var path = Path()
        func line(_ pts: [(CGFloat, CGFloat)]) {
            path.move(to: p(pts[0].0, pts[0].1))
            for q in pts.dropFirst() { path.addLine(to: p(q.0, q.1)) }
        }
        switch state {
        case .base:
            path.addRoundedRect(in: box(8, 4, 12, 12), cornerSize: CGSize(width: 2 * s, height: 2 * s))
            line([(4, 7.5), (8, 7.5)]); line([(4, 12.5), (8, 12.5)])
            line([(11, 16), (11, 19.5)]); line([(14, 16), (14, 19.5)]); line([(17, 16), (17, 19.5)])
            path.addRoundedRect(in: box(11.5, 7.5, 5, 5), cornerSize: CGSize(width: s, height: s))
        case .attached, .elsewhere:
            path.move(to: p(12, 7))
            path.addArc(tangent1End: p(6, 7), tangent2End: p(6, 19), radius: 2 * s)
            path.addArc(tangent1End: p(6, 19), tangent2End: p(18, 19), radius: 2 * s)
            path.addArc(tangent1End: p(18, 19), tangent2End: p(18, 7), radius: 2 * s)
            path.addLine(to: p(18, 11.5))
            line([(2, 10.5), (6, 10.5)]); line([(2, 15.5), (6, 15.5)])
            line([(9, 19), (9, 22.5)]); line([(12, 19), (12, 22.5)]); line([(15, 19), (15, 22.5)])
            if state == .attached {
                line([(15, 5), (17.5, 7.5), (22.5, 2.5)])
            } else {
                path.addRoundedRect(in: box(9.5, 10.5, 5, 5), cornerSize: CGSize(width: s, height: s))
                line([(17, 7), (22, 2)]); line([(17.5, 2), (22, 2), (22, 6.5)])
            }
        case .none:
            path.move(to: p(11.5, 7))
            path.addArc(tangent1End: p(18, 7), tangent2End: p(18, 19), radius: 2 * s)
            path.addLine(to: p(18, 13.5))
            path.move(to: p(6, 10.5))
            path.addArc(tangent1End: p(6, 19), tangent2End: p(18, 19), radius: 2 * s)
            path.addLine(to: p(14.5, 19))
            line([(2, 10.5), (6, 10.5)]); line([(2, 15.5), (6, 15.5)])
            line([(9, 19), (9, 22.5)]); line([(12, 19), (12, 22.5)])
            line([(3, 3), (21, 21)])
        }
        return path
    }
}

private struct ClickerGlyphLitScreen: Shape {
    func path(in r: CGRect) -> Path {
        let s = r.width / 24
        return Path(roundedRect: CGRect(x: r.minX + 8.5 * s, y: r.minY + 9.5 * s, width: 7 * s, height: 7 * s), cornerRadius: 1.5 * s)
    }
}

/// The product image AccessorySetupKit shows in its picker: the base glyph, ink on white, 180 pt.
@MainActor enum ClickerArt {
    static func pickerImage() -> UIImage {
        let r = ImageRenderer(content: ClickerGlyph(state: .base, size: 160).foregroundStyle(Color(hex: 0x111318))
            .frame(width: 180, height: 180).background(Color.white))
        r.scale = 3
        return r.uiImage ?? UIImage()
    }
}

// MARK: - Inputs

struct NeoField: ViewModifier {
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: Radius.sm)
        content
            .neo(.body)
            .foregroundStyle(Neo.ink)
            .padding(.horizontal, Space.s4)
            .frame(minHeight: Size.touchTarget)
            .face(shape, fill: Neo.surfaceSunken)
    }
}

extension View {
    func neoField() -> some View { modifier(NeoField()) }
}
