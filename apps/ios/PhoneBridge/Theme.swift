import SwiftUI
import UIKit

// Pop for iPhone: design/system.md, values from design/tokens.json (color.light / color.dark, type.scale, space, radius,
// border, shadow, size, motion, statusDot, led). One system for the computer and both phone apps; it replaces "Neo".
// Vibrant neubrutalism: ink outlines and hard shadows, but in colour. The Afterburner gradient (violet → magenta →
// orange) is the brand; every card has its own tone; the canvas is a slowly drifting aurora. The status dot is still
// the Keyboard's light (same colour, same motion, same meaning) and the stamp is still its ✓/✗.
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
    static let canvas = Color(light: 0xFFF5EC, dark: 0x0E0A1F)
    static let surface = Color(light: 0xFFFFFF, dark: 0x1B1435)
    static let surfaceSunken = Color(light: 0xF8F2FF, dark: 0x140F2A)
    static let surfaceSelected = Color(light: 0xEDE5FF, dark: 0x2C2060)
    static let ink = Color(light: 0x1A1033, dark: 0xF5F1FF)
    static let inkMuted = Color(light: 0x4E4566, dark: 0xBDB3DD)
    static let inkSubtle = Color(light: 0x625A7A, dark: 0x9D93C2)
    static let border = Color(light: 0x1A1033, dark: 0xD8CCFF)
    static let shadow = Color(light: 0x1A1033, dark: 0x7A55FF)
    static let focus = Color(light: 0x6A3DF0, dark: 0xB9A4FF)
    static let accent = Color(hex: 0x6A3DF0)
    static let accentEnd = Color(hex: 0xC42A86)
    static let onAccent = Color.white
    static let accentPressed = Color(hex: 0x5527D6)
    static let accentText = Color(light: 0x5A2FE0, dark: 0xB9A4FF)
    static let success = Color(hex: 0x2EE59D)
    static let successText = Color(light: 0x087A4C, dark: 0x2EE59D)
    static let working = Color(hex: 0x22D3EE)
    static let workingText = Color(light: 0x0A6C83, dark: 0x22D3EE)
    static let warning = Color(hex: 0xFFC21A)
    static let warningText = Color(light: 0x8A5600, dark: 0xFFC21A)
    static let danger = Color(hex: 0xFF5A6E)
    static let dangerText = Color(light: 0xC2183A, dark: 0xFF7A8B)
    static let switching = Color(hex: 0xB16CFF)
    static let switchingText = Color(light: 0x7A2BC9, dark: 0xC99BFF)
    static let neutral = Color(light: 0xA69FBC, dark: 0x5E5680)
    /// Text and glyphs on every signal and tone fill (always ink-dark).
    static let onSignal = Color(light: 0x1A1033, dark: 0x0E0A1F)
    static let onNeutral = Color(light: 0x1A1033, dark: 0xF5F1FF)
    static let screenBackdrop = Color(light: 0x0B0816, dark: 0x06040E)
    static let tapMarker = Color(hex: 0x22D3EE)

    /// The logo's ink: always deep violet-black, since the mark sits on its own white phone.
    static let logoInk = Color(hex: 0x1A1033)
    static let brandStart = Color(hex: 0x6A3DF0)
    static let brandMid = Color(hex: 0xE0359B)
    static let brandEnd = Color(hex: 0xFF9A3C)

    /// Afterburner: the brand gradient (logo, hero titles, progress, the finished line of the step list).
    static let brand = LinearGradient(colors: [brandStart, brandMid, brandEnd], startPoint: .topLeading, endPoint: .bottomTrailing)
    /// Primary buttons: violet into magenta (white text stays ≥ 4.5:1 across it).
    static let action = LinearGradient(colors: [accent, accentEnd], startPoint: .leading, endPoint: .trailing)
    static let actionPressed = LinearGradient(colors: [accentPressed, Color(hex: 0xA8216F)], startPoint: .leading, endPoint: .trailing)
}

/// What a colour means (design/prototypes/index.html): one hue, one job, everywhere. The loop's three parts, the AI
/// acting, and the three outcomes. A button takes the tone of the part it fixes.
enum Tone: Equatable {
    /// Your side: your computer, where the AI thinks and your orders come from.
    case computer
    /// The AI's eyes: this iPhone's screen, shared.
    case screen
    /// The AI's hands: the Phonepilot Keyboard (Bluetooth, AssistiveTouch, Wi-Fi).
    case keyboard
    /// The AI acting, and only that.
    case ai
    case done, needs, broken

    /// The fill (ink text on it stays ≥ 4.5:1).
    var color: Color {
        switch self {
        case .computer: Color(hex: 0x8B6CFF)
        case .screen: Color(hex: 0xFF5FB4)
        case .keyboard: Color(hex: 0xFF9A3C)
        case .ai: Color(hex: 0x22D3EE)
        case .done: Color(hex: 0x2EE59D)
        case .needs: Color(hex: 0xFFC21A)
        case .broken: Color(hex: 0xFF5A6E)
        }
    }

    /// The same meaning as text on a surface.
    var text: Color {
        switch self {
        case .computer: Neo.accentText
        case .screen: Color(light: 0xB0206F, dark: 0xFF8AC6)
        case .keyboard: Color(light: 0x9A4A00, dark: 0xFFB36B)
        case .ai: Neo.workingText
        case .done: Neo.successText
        case .needs: Neo.warningText
        case .broken: Neo.dangerText
        }
    }

    /// A wash of the tone for large fills behind ink text.
    var wash: Color { color.opacity(0.18) }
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
    static let xs: CGFloat = 6, sm: CGFloat = 12, md: CGFloat = 18, sheet: CGFloat = 24
}

enum Border {
    static let thin: CGFloat = 1.5, regular: CGFloat = 2, strong: CGFloat = 2.5, focus: CGFloat = 3
}

enum Shadow {
    static let sm: CGFloat = 2, md: CGFloat = 4, lg: CGFloat = 5, xl: CGFloat = 7
}

enum Size {
    static let touchTarget: CGFloat = 48
    static let buttonSm: CGFloat = 36, buttonMd: CGFloat = 44, buttonLg: CGFloat = 54
    static let stamp: CGFloat = 22, stampLarge: CGFloat = 30
    static let dot: CGFloat = 12, dotLarge: CGFloat = 16
    static let glyphCard: CGFloat = 26, glyphHero: CGFloat = 48
}

enum Motion {
    static let standard = Animation.timingCurve(0.2, 0, 0, 1, duration: 0.22)
    static let press = Animation.spring(response: 0.16, dampingFraction: 0.9)
    static let release = Animation.spring(response: 0.32, dampingFraction: 0.55)
    /// stepStamp: lands hard, then settles with a little bounce.
    static let stamp = Animation.spring(response: 0.3, dampingFraction: 0.5)
    static let insert = Animation.spring(response: 0.45, dampingFraction: 0.78)
    static let fast = Animation.linear(duration: 0.12)
    /// Card and hero entrances.
    static let rise = Animation.spring(response: 0.55, dampingFraction: 0.8)
}

// MARK: - Type

/// type.scale: display/title/label use SF Pro black expanded (label uppercase, +0.08 em); the rest SF Pro; mono SF Mono.
enum NeoType {
    case hero, display, title, heading, body, bodyStrong, message, small, smallStrong, caption, label, mono

    var size: CGFloat {
        switch self {
        case .hero: 40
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
        case .hero: 42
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
        case .hero, .display, .title, .label: .black
        case .heading, .bodyStrong, .smallStrong: .bold
        case .caption, .mono: .medium
        case .body, .message, .small: .regular
        }
    }

    var textStyle: Font.TextStyle {
        switch self {
        case .hero, .display: .largeTitle
        case .title: .title2
        case .heading: .headline
        case .body, .bodyStrong, .message: .body
        case .small, .smallStrong: .subheadline
        case .caption, .mono: .caption
        case .label: .caption2
        }
    }

    var isDisplayFace: Bool { self == .hero || self == .display || self == .title || self == .label }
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
            case .hero, .display: spaced.tracking(size * -0.02)
            default: spaced
            }
        }
    }
}

extension View {
    func neo(_ style: NeoType) -> some View { modifier(NeoFont(style)) }

    /// The aurora behind everything (under the safe areas too), accent tint.
    func neoScreen() -> some View {
        self
            .background(Neo.canvas.ignoresSafeArea())
            .containerBackground(for: .navigation) { AuroraBackground() }
            .tint(Neo.accent)
    }

    /// A zero-blur shadow: a copy of `shape` in `color`, offset down and right.
    func hardShadow<S: Shape>(_ shape: S, offset: CGFloat, color: Color = Neo.shadow, visible: Bool = true) -> some View {
        background(shape.fill(color).offset(x: offset, y: offset).opacity(visible ? 1 : 0))
    }

    /// Fill + border in one shape.
    func face<S: InsettableShape>(_ shape: S, fill: Color, border: Color = Neo.border, width: CGFloat = Border.regular) -> some View {
        background(fill, in: shape).overlay(shape.strokeBorder(border, lineWidth: width))
    }

    /// Springs in from below on first appearance; `order` staggers siblings. Reduced motion: a plain fade.
    func rise(_ order: Int = 0) -> some View { modifier(Rise(order: order)) }
}

private struct Rise: ViewModifier {
    let order: Int
    @State private var shown = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .opacity(shown ? 1 : 0)
            .offset(y: shown || reduceMotion ? 0 : 22)
            .scaleEffect(shown || reduceMotion ? 1 : 0.97, anchor: .top)
            .onAppear {
                guard !shown else { return }
                withAnimation(reduceMotion ? .linear(duration: 0.15) : Motion.rise.delay(Double(order) * 0.07)) { shown = true }
            }
    }
}

// MARK: - Aurora (the canvas)

/// A slowly drifting mesh of the brand's colours, washed out so ink text reads on it. It drifts for the first half
/// minute after it appears and then holds still (an iPhone left at home keeps this screen on for hours).
struct AuroraBackground: View {
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var start = Date()
    @State private var settled = false

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30, paused: settled || reduceMotion)) { ctx in
            let t = Float(ctx.date.timeIntervalSince(start))
            MeshGradient(width: 3, height: 3, points: points(t), colors: colors)
        }
        .ignoresSafeArea()
        .task {
            try? await Task.sleep(for: .seconds(30))
            settled = true
        }
        .accessibilityHidden(true)
    }

    private func points(_ t: Float) -> [SIMD2<Float>] {
        let a = 0.08 * sin(t * 0.35), b = 0.08 * cos(t * 0.28), c = 0.06 * sin(t * 0.22 + 1)
        return [
            [0, 0], [0.5 + a, 0], [1, 0],
            [0, 0.45 + b], [0.5 + c, 0.5 + a], [1, 0.55 - b],
            [0, 1], [0.5 - a, 1], [1, 1],
        ]
    }

    private var colors: [Color] {
        if scheme == .dark {
            return [Color(hex: 0x2A1460), Color(hex: 0x0E0A1F), Color(hex: 0x3A0F3A),
                    Color(hex: 0x0E0A1F), Color(hex: 0x120C28), Color(hex: 0x0E0A1F),
                    Color(hex: 0x0B2233), Color(hex: 0x0E0A1F), Color(hex: 0x3A1E10)]
        }
        return [Color(hex: 0xE9DFFF), Color(hex: 0xFFF5EC), Color(hex: 0xFFDDEE),
                Color(hex: 0xFFF5EC), Color(hex: 0xFFF8F2), Color(hex: 0xFFF5EC),
                Color(hex: 0xD9F7FF), Color(hex: 0xFFF5EC), Color(hex: 0xFFE4CC)]
    }
}

// MARK: - The Phonepilot mark (design/brand/icon-master.svg, drawn live)

/// The logo: a phone sticker being clicked by the Keyboard's pointer. Animated, the pointer clicks every few seconds and
/// a ripple rings out from the tap, while the phone floats a little.
struct PilotMark: View {
    var size: CGFloat = 56
    var animated = true
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let live = animated && !reduceMotion
        TimelineView(.animation(minimumInterval: 1 / 60, paused: !live)) { ctx in
            let t = live ? ctx.date.timeIntervalSinceReferenceDate : 0.9
            Canvas { g, sz in draw(&g, sz, t: t) }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    private static let cursor: [CGPoint] = [(0, 0), (0, 27), (7.4, 20), (13.1, 31.4), (19, 28.5), (13.3, 17.2), (23.6, 16.5)]
        .map { CGPoint(x: $0.0, y: $0.1) }

    private func draw(_ g: inout GraphicsContext, _ sz: CGSize, t: Double) {
        let ink = Neo.logoInk
        let drop = scheme == .dark ? Neo.brandMid : Neo.logoInk
        let cycle = 2.8
        let p = t.truncatingRemainder(dividingBy: cycle) / cycle
        // Press: 0 → 0.1 down, 0.1 → 0.2 back up.
        let press = p < 0.1 ? p / 0.1 : (p < 0.2 ? 1 - (p - 0.1) / 0.1 : 0)
        let float = sin(t * 1.3) * 1.4

        g.scaleBy(x: sz.width / 108, y: sz.height / 108)
        g.translateBy(x: 1.5, y: -1.5 + float)

        // The phone, tilted.
        var phone = g
        phone.translateBy(x: 50, y: 54)
        phone.rotate(by: .degrees(-12 + sin(t * 0.9) * 1.2))
        phone.translateBy(x: -50, y: -54)
        let body = Path(roundedRect: CGRect(x: 31, y: 18, width: 38, height: 70), cornerRadius: 11)
        phone.fill(body.offsetBy(dx: 5, dy: 5), with: .color(drop))
        phone.fill(body, with: .color(.white))
        phone.stroke(body, with: .color(ink), lineWidth: 3.8)
        phone.fill(Path(roundedRect: CGRect(x: 45, y: 24, width: 10, height: 3.4), cornerRadius: 1.7), with: .color(ink))
        let tap = CGPoint(x: 50, y: 52)
        func ring(_ r: Double) -> Path { Path(ellipseIn: CGRect(x: tap.x - r, y: tap.y - r, width: 2 * r, height: 2 * r)) }
        phone.stroke(ring(14.5), with: .color(Neo.tapMarker.opacity(0.55)), lineWidth: 2.6)
        phone.stroke(ring(9), with: .color(Neo.tapMarker), lineWidth: 3.4)
        phone.fill(ring(4.2 + press * 1.6), with: .color(Neo.tapMarker))
        // The ripple of this click.
        if p > 0.08 && p < 0.75 {
            let q = (p - 0.08) / 0.67
            phone.stroke(ring(6 + q * 20), with: .color(Neo.tapMarker.opacity(0.9 * (1 - q))), lineWidth: 3 * (1 - q) + 0.6)
        }

        // The pointer, pressing in toward its tip.
        var pointer = g
        pointer.translateBy(x: 52.5 - press * 1.5, y: 53 - press * 1.5)
        pointer.scaleBy(x: 1 - press * 0.1, y: 1 - press * 0.1)
        var arrow = Path()
        arrow.addLines(Self.cursor)
        arrow.closeSubpath()
        let round = StrokeStyle(lineWidth: 3.4, lineJoin: .round)
        let d = 3.2 * (1 - press)
        pointer.fill(arrow.offsetBy(dx: d, dy: d), with: .color(drop))
        pointer.stroke(arrow.offsetBy(dx: d, dy: d), with: .color(drop), style: round)
        pointer.fill(arrow, with: .color(Color(hex: 0xFFD23F)))
        pointer.stroke(arrow, with: .color(ink), style: round)
    }
}

/// "Phonepilot" in the display face, filled with the brand gradient.
struct Wordmark: View {
    var style: NeoType = .hero
    var body: some View {
        Text("Phonepilot").neo(style).foregroundStyle(Neo.brand).accessibilityAddTraits(.isHeader)
    }
}

// MARK: - Confetti (a finished setup or attach)

/// A one-shot burst of tone-coloured pieces from the top of the view, each time `trigger` changes. Reduced motion: none.
struct ConfettiBurst: View {
    var trigger: Int
    @State private var start: Date?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private static let tones: [Tone] = [.computer, .screen, .keyboard, .ai, .done, .needs]

    var body: some View {
        TimelineView(.animation(paused: start == nil)) { ctx in
            Canvas { g, size in
                guard let start else { return }
                let e = ctx.date.timeIntervalSince(start)
                guard e < 2.4 else { return }
                for i in 0..<80 {
                    let r = { (k: Int) in Double((i &* 7919 &+ k &* 104_729) % 1000) / 1000 }
                    let angle = -Double.pi / 2 + (r(1) - 0.5) * 2.4
                    let speed = 380 + r(2) * 520
                    let x = size.width / 2 + cos(angle) * speed * e
                    let y = size.height * 0.28 + sin(angle) * speed * e + 0.5 * 1100 * e * e
                    var piece = g
                    piece.opacity = e > 1.6 ? max(0, 1 - (e - 1.6) / 0.8) : 1
                    piece.translateBy(x: x, y: y)
                    piece.rotate(by: .radians(e * (4 + r(3) * 8) * (r(4) > 0.5 ? 1 : -1)))
                    let w = 7 + r(5) * 6, h = r(6) > 0.5 ? w * 0.5 : w
                    let rect = CGRect(x: -w / 2, y: -h / 2, width: w, height: h)
                    let shape = r(7) > 0.7 ? Path(ellipseIn: rect) : Path(roundedRect: rect, cornerRadius: 1.5)
                    piece.fill(shape, with: .color(Self.tones[i % Self.tones.count].color))
                    piece.stroke(shape, with: .color(Neo.logoInk), lineWidth: 1.2)
                }
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onChange(of: trigger) { _, _ in
            guard !reduceMotion else { return }
            start = .now
            Task { try? await Task.sleep(for: .seconds(2.5)); start = nil }
        }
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

/// Primary (the action gradient), secondary (surface), danger, ghost. Ink border on a hard shadow; pressing pushes the
/// face into its shadow with a spring. Disabled: sunken fill, subtle text and border, no shadow.
struct NeoButtonStyle: ButtonStyle {
    enum Kind: Equatable { case primary, secondary, danger, ghost, tone(Tone) }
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
        let shape = RoundedRectangle(cornerRadius: Radius.sm, style: .continuous)
        let pressed = configuration.isPressed && isEnabled
        let d = style.kind == .ghost ? 0 : (style.height == .sm ? Shadow.sm + 1 : Shadow.md)
        let h: CGFloat = switch style.height { case .sm: Size.buttonSm; case .md: Size.buttonMd; case .lg: Size.buttonLg }
        configuration.label
            .neo(style.height == .sm ? .smallStrong : .bodyStrong)
            .multilineTextAlignment(.center)
            .foregroundStyle(isEnabled ? foreground : Neo.inkSubtle)
            .frame(maxWidth: style.fill ? .infinity : nil, minHeight: h)
            .padding(.horizontal, style.height == .sm ? Space.s4 : Space.s5)
            .background {
                if style.kind != .ghost {
                    if !isEnabled {
                        shape.fill(Neo.surfaceSunken)
                    } else if style.kind == .primary {
                        shape.fill(pressed ? Neo.actionPressed : Neo.action)
                    } else if case .tone(let t) = style.kind {
                        shape.fill(t.color).brightness(pressed ? -0.08 : 0)
                    } else {
                        shape.fill(style.kind == .danger ? Neo.danger : Neo.surface)
                    }
                    shape.strokeBorder(isEnabled ? Neo.border : Neo.inkSubtle, lineWidth: Border.regular)
                }
            }
            .offset(x: pressed ? d : 0, y: pressed ? d : 0)
            .scaleEffect(pressed && style.kind == .ghost ? 0.95 : 1)
            .hardShadow(shape, offset: d, color: style.kind == .secondary ? Neo.shadow : Neo.logoInk, visible: isEnabled && style.kind != .ghost)
            .frame(minHeight: Size.touchTarget)
            .contentShape(Rectangle())
            .animation(reduceMotion ? nil : (pressed ? Motion.press : Motion.release), value: pressed)
    }

    private var foreground: Color {
        switch style.kind {
        case .primary: Neo.onAccent
        case .secondary: Neo.ink
        case .danger, .tone: Neo.onSignal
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
    /// Filled with the tone of the part it fixes.
    static func tone(_ t: Tone, small: Bool = false) -> NeoButtonStyle {
        NeoButtonStyle(kind: .tone(t), height: small ? .sm : .lg, fill: !small)
    }
}

// MARK: - Card

/// surface, strong border, radius md, a hard shadow in the card's tone, padding 16. Header row: the label as a tone
/// chip (with an optional SF Symbol) on the left, optional trailing view on the right.
struct Card<Trailing: View, Content: View>: View {
    var label: String?
    var tone: Tone?
    var icon: String?
    @ViewBuilder var trailing: Trailing
    @ViewBuilder var content: Content

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Radius.md, style: .continuous)
        VStack(alignment: .leading, spacing: Space.s4) {
            if let label {
                HStack {
                    ToneChip(text: label, tone: tone, icon: icon).accessibilityAddTraits(.isHeader)
                    Spacer(minLength: Space.s3)
                    trailing
                }
            }
            content
        }
        .padding(Space.s5)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background {
            // A soft glow of the tone in the top corner, so each card carries its colour.
            if let tone {
                shape.fill(Neo.surface)
                    .overlay(alignment: .topTrailing) {
                        Circle().fill(tone.color.opacity(0.22)).frame(width: 180, height: 180).blur(radius: 50).offset(x: 60, y: -70)
                    }
                    .clipShape(shape)
            } else {
                shape.fill(Neo.surface)
            }
        }
        .overlay(shape.strokeBorder(Neo.border, lineWidth: Border.strong))
        .hardShadow(shape, offset: Shadow.lg, color: tone?.color ?? Neo.shadow)
        .padding(.trailing, Shadow.lg)
    }
}

extension Card where Trailing == EmptyView {
    init(label: String? = nil, tone: Tone? = nil, icon: String? = nil, @ViewBuilder content: () -> Content) {
        self.init(label: label, tone: tone, icon: icon, trailing: { EmptyView() }, content: content)
    }
}

/// A card or section label: uppercase display face in ink on the tone, thin ink border.
struct ToneChip: View {
    var text: String
    var tone: Tone?
    var icon: String?

    var body: some View {
        HStack(spacing: Space.s2) {
            if let icon { Image(systemName: icon).font(.system(size: 11, weight: .heavy)) }
            Text(text).neo(.label)
        }
        .foregroundStyle(tone == nil ? Neo.inkMuted : Neo.onSignal)
        .padding(.horizontal, tone == nil ? 0 : Space.s3)
        .padding(.vertical, tone == nil ? 0 : 5)
        .background {
            if let tone {
                Capsule().fill(tone.color).overlay(Capsule().strokeBorder(Neo.logoInk, lineWidth: Border.thin))
            }
        }
    }
}

/// A thin divider inside a card.
struct CardRule: View {
    var body: some View { Rectangle().fill(Neo.border.opacity(0.18)).frame(height: Border.thin) }
}

/// Status in a capsule: the dot, a few words, on a wash of the state's colour.
struct StatusPill: View {
    var state: DotState
    var text: String

    var body: some View {
        HStack(spacing: Space.s3) {
            StatusDot(state: state)
            Text(text).neo(.smallStrong).foregroundStyle(Neo.ink)
        }
        .padding(.leading, Space.s3)
        .padding(.trailing, Space.s4)
        .padding(.vertical, 7)
        .background(Capsule().fill(Neo.surface))
        .background(Capsule().fill(state.color.opacity(0.35)).offset(x: 3, y: 3))
        .overlay(Capsule().strokeBorder(Neo.border, lineWidth: Border.regular))
        .accessibilityElement(children: .combine)
    }
}

/// An indeterminate progress bar sweeping through a sunken track: cyan while the AI works, the part's tone while it connects.
struct WorkingBar: View {
    var fill: Color = Tone.ai.color
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(paused: reduceMotion)) { ctx in
            GeometryReader { geo in
                let w = geo.size.width
                let p = reduceMotion ? 0.5 : ctx.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.6) / 1.6
                Capsule().fill(Neo.surfaceSunken)
                    .overlay(alignment: .leading) {
                        Capsule().fill(LinearGradient(colors: [fill.opacity(0), fill, fill.opacity(0)], startPoint: .leading, endPoint: .trailing))
                            .frame(width: w * 0.4).offset(x: -w * 0.4 + p * w * 1.4)
                    }
                    .clipShape(Capsule())
                    .overlay(Capsule().strokeBorder(Neo.border, lineWidth: Border.thin))
            }
        }
        .frame(height: 10)
        .accessibilityHidden(true)
    }
}

// MARK: - Status dot (the Keyboard's light)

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
    /// A radar ping rings out of the dot: something is happening right now.
    var pings: Bool { animates || self == .working || self == .ready }
    var pingPeriod: Double { self == .ready ? 2.6 : (self == .connecting ? 1 : 1.6) }
}

struct StatusDot: View {
    var state: DotState
    var size: CGFloat = Size.dot
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Group {
            if state.pings && !reduceMotion {
                TimelineView(.animation(minimumInterval: 1 / 30)) { ctx in
                    let t = ctx.date.timeIntervalSinceReferenceDate
                    let q = t.truncatingRemainder(dividingBy: state.pingPeriod) / state.pingPeriod
                    ZStack {
                        Circle().stroke(state.color, lineWidth: 2)
                            .scaleEffect(1 + q * 1.4).opacity((1 - q) * 0.8)
                        dot(state.animates ? state.level(at: t) : 1)
                    }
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

// MARK: - Stamp (the Keyboard's ✓/✗)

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

/// Rounded square, 2 border; done/failed land with stepStamp (scale 1.6 → 1, −12° → 0, springy), throw a ring of their
/// colour, and get a small shadow. Current gently pulses.
struct Stamp: View {
    var state: StampState
    var size: CGFloat = Size.stamp
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var landed = true
    @State private var burst = 1.0

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Radius.xs, style: .continuous)
        let lands = state == .done || state == .failed
        ZStack {
            shape.fill(state.fill)
            shape.strokeBorder(Neo.border, lineWidth: Border.regular)
            glyph.stroke(state == .skipped ? Neo.onNeutral : Neo.onSignal,
                         style: StrokeStyle(lineWidth: max(2.2, size / 9), lineCap: .round, lineJoin: .round))
                .padding(size * 0.26)
        }
        .frame(width: size, height: size)
        .scaleEffect(landed ? 1 : 1.6)
        .rotationEffect(.degrees(landed ? 0 : -12))
        .opacity(landed ? 1 : 0)
        .hardShadow(shape, offset: Shadow.sm, visible: lands && landed)
        .background {
            shape.stroke(state.fill, lineWidth: 3)
                .scaleEffect(1 + burst * 0.9)
                .opacity(1 - burst)
        }
        .phaseAnimator(state == .current && !reduceMotion ? [false, true] : [false]) { v, up in
            v.scaleEffect(up ? 1.08 : 1)
        } animation: { _ in .easeInOut(duration: 0.7) }
        .onChange(of: state) { _, new in
            guard new == .done || new == .failed, !reduceMotion else { return }
            landed = false
            burst = 0
            withAnimation(Motion.stamp) { landed = true }
            withAnimation(.easeOut(duration: 0.6).delay(0.08)) { burst = 1 }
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

/// Stamps joined by a line: the brand gradient up to the current step, a dotted neutral line after it. Each row may
/// carry an action.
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
                            Group {
                                if i < current {
                                    Rectangle().fill(Neo.brand)
                                } else {
                                    Rectangle().fill(.clear).overlay(
                                        Line().stroke(Neo.neutral, style: StrokeStyle(lineWidth: Border.strong, lineCap: .round, dash: [2, 6])))
                                }
                            }
                            .frame(width: Border.strong + 1).frame(minHeight: Space.s5, maxHeight: .infinity)
                            .padding(.vertical, Space.s2)
                            .animation(Motion.standard, value: current)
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

private struct Line: Shape {
    func path(in r: CGRect) -> Path {
        Path { p in p.move(to: CGPoint(x: r.midX, y: r.minY)); p.addLine(to: CGPoint(x: r.midX, y: r.maxY)) }
    }
}

/// How many of `steps` are done, as a chunky gradient bar with a count ("2 of 4").
struct StepProgress: View {
    let done: Int
    let total: Int

    var body: some View {
        HStack(spacing: Space.s4) {
            GeometryReader { geo in
                let f = total == 0 ? 0 : CGFloat(done) / CGFloat(total)
                Capsule().fill(Neo.surface)
                    .overlay(alignment: .leading) {
                        Capsule().fill(Neo.brand).frame(width: max(14, geo.size.width * f))
                    }
                    .clipShape(Capsule())
                    .overlay(Capsule().strokeBorder(Neo.border, lineWidth: Border.regular))
                    .animation(Motion.release, value: done)
            }
            .frame(height: 16)
            Text("\(done) of \(total)").neo(.mono).foregroundStyle(Neo.inkMuted).monospacedDigit()
                .contentTransition(.numericText())
                .animation(Motion.standard, value: done)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(done) of \(total) steps done")
    }
}

/// A rounded tile in a tone holding a glyph: the Keyboard's icon on its card, the header of the attach sheet.
struct GlyphTile<Glyph: View>: View {
    var tone: Tone
    var size: CGFloat = 52
    @ViewBuilder var glyph: Glyph

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
        glyph
            .foregroundStyle(Neo.onSignal)
            .frame(width: size, height: size)
            .face(shape, fill: tone.color, border: Neo.logoInk)
            .hardShadow(shape, offset: Shadow.sm + 1, color: Neo.logoInk)
            .padding(.trailing, Shadow.sm + 1)
    }
}

// MARK: - The Keyboard glyph (design/system.md § The Clicker glyph)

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
