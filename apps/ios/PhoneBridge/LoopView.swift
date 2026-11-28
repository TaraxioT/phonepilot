import SwiftUI

// The Loop (design/prototypes/1-the-loop.html). The AI can use this iPhone only when a loop is closed: it sees the
// screen (eyes), thinks on your computer, and touches through the Keyboard (hands). The brand gradient is that loop:
// each arc lights when its link works, so the gradient is whole only when everything is, and it breaks exactly where
// something is missing. Cyan moves around it only while the AI acts: one dot per tap down to the phone, one tile per
// screen frame back up.

/// One link of the loop.
enum LinkState: Equatable {
    case on, off, pending, broken
}

struct LoopLinks: Equatable {
    /// Your computer ↔ the Keyboard: the Keyboard is online and takes orders.
    var hands: LinkState
    /// The Keyboard ↔ this iPhone: connected over Bluetooth, AssistiveTouch on.
    var touch: LinkState
    /// This iPhone ↔ your computer: the screen is shared.
    var eyes: LinkState

    var onCount: Int { [hands, touch, eyes].filter { $0 == .on }.count }
}

/// What the whole screen is about right now; it sets the ring's mood, the centre word and the wash behind everything.
enum LoopMood: Equatable {
    case setup, ready, working, needsYou, broken, unreachable

    var tone: Tone? {
        switch self {
        case .setup, .ready: nil
        case .working: .ai
        case .needsYou: .needs
        case .broken, .unreachable: .broken
        }
    }
}

// MARK: - The ring

struct LoopRing: View {
    var links: LoopLinks
    var mood: LoopMood
    var word: String
    var sub: String?
    var keyboardLabel: String
    var size: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var r: CGFloat { size * 0.37 }
    private var band: CGFloat { size * 0.062 }
    private var node: CGFloat { size * 0.215 }

    /// Fractions of the circle, clockwise from the top: computer (0) → Keyboard (⅓) → iPhone (⅔) → computer.
    private static var arcs: [(KeyPath<LoopLinks, LinkState>, Double, Double)] { [(\.hands, 0, 1 / 3), (\.touch, 1 / 3, 2 / 3), (\.eyes, 2 / 3, 1)] }

    var body: some View {
        ZStack {
            Circle().stroke(Neo.neutral.opacity(0.16), lineWidth: band).frame(width: 2 * r, height: 2 * r)
            ZStack {
                ForEach(0..<3, id: \.self) { i in
                    let (key, a, b) = Self.arcs[i]
                    LoopArc(state: links[keyPath: key], from: a, to: b, radius: r, band: band)
                }
            }
            .saturation(mood == .needsYou || mood == .unreachable ? 0.25 : 1)
            .opacity(mood == .needsYou || mood == .unreachable ? 0.6 : 1)
            Circle().stroke(Neo.border.opacity(0.85), lineWidth: 1.5).frame(width: 2 * r + band + 3, height: 2 * r + band + 3)
            Circle().stroke(Neo.border.opacity(0.85), lineWidth: 1.5).frame(width: 2 * r - band - 3, height: 2 * r - band - 3)

            if mood == .working && !reduceMotion { LoopTraffic(radius: r, node: node) }

            center
            nodes
        }
        .frame(width: size, height: size)
        .padding(.top, 18)
        .animation(Motion.release, value: mood)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(word). \(sub ?? "")")
    }

    private var center: some View {
        VStack(spacing: Space.s3) {
            Group {
                switch mood {
                case .ready: Text(word).foregroundStyle(Neo.brand)
                case .working: Text(word).foregroundStyle(Tone.ai.text)
                case .needsYou: Text(word).foregroundStyle(Tone.needs.text)
                case .broken, .unreachable: Text(word).foregroundStyle(Tone.broken.text)
                case .setup: Text(word).foregroundStyle(Neo.ink)
                }
            }
            .neo(.display)
            .multilineTextAlignment(.center)
            .minimumScaleFactor(0.6)
            .lineLimit(2)
            .contentTransition(.numericText())
            if let sub {
                Text(sub).neo(.smallStrong).foregroundStyle(Neo.inkMuted).multilineTextAlignment(.center).lineLimit(3)
                    .minimumScaleFactor(0.8)
            }
        }
        .frame(width: 2 * r - band - node * 0.4)
        .animation(Motion.standard, value: word)
    }

    private var nodes: some View {
        let s = sin(Double.pi / 3) * r, c = r / 2
        // The ring runs through the bottom nodes, so a label right under one sits on the ring. Drop those labels below
        // the ring's outer edge (r + band/2), measured from the node's own bottom edge (c + node/2).
        let drop = r + band / 2 + 26 - (c + node / 2)
        let computerLive = mood != .unreachable
        let keyboardLive = links.hands == .on || links.touch == .on
        return ZStack {
            LoopNode(tone: .computer, live: computerLive, size: node, label: "Your computer", labelAbove: true) {
                Image(systemName: "desktopcomputer").font(.system(size: node * 0.4, weight: .bold))
            }
            .offset(y: -r)
            LoopNode(tone: .keyboard, live: keyboardLive, size: node, label: keyboardLabel, labelDrop: drop) {
                ClickerGlyph(state: links.touch == .on ? .attached : .base, size: node * 0.5)
            }
            .offset(x: s, y: c)
            LoopNode(tone: .screen, live: true, size: node, label: "This iPhone", labelDrop: drop,
                     ripple: mood == .working && !reduceMotion) {
                Image(systemName: "iphone").font(.system(size: node * 0.42, weight: .bold))
            }
            .offset(x: -s, y: c)
        }
    }
}

/// One arc: lit with the brand gradient (drawn in when it comes on), a dashed gap when off, its own colour marching
/// when connecting, red dashes when broken.
private struct LoopArc: View {
    var state: LinkState
    var from: Double
    var to: Double
    var radius: CGFloat
    var band: CGFloat
    @State private var drawn: Double = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static var gradient: AngularGradient { AngularGradient(stops: [
        .init(color: Neo.brandStart, location: 0), .init(color: Neo.brandEnd, location: 1 / 3),
        .init(color: Neo.brandMid, location: 2 / 3), .init(color: Neo.brandStart, location: 1),
    ], center: .center) }

    /// The colour of the part this arc leads into (pending dashes).
    private var hue: Color { from < 0.3 ? Neo.brandEnd : (from < 0.6 ? Neo.brandMid : Neo.brandStart) }

    var body: some View {
        let gap = 0.012
        ZStack {
            Circle().trim(from: from, to: from + (to - from) * drawn)
                .stroke(Self.gradient, style: StrokeStyle(lineWidth: band, lineCap: .butt))
            switch state {
            case .on:
                EmptyView()
            case .off:
                Circle().trim(from: from + gap, to: to - gap)
                    .stroke(Neo.neutral, style: StrokeStyle(lineWidth: 3.5, lineCap: .round, dash: [0.5, 10]))
            case .broken:
                Circle().trim(from: from + gap, to: to - gap)
                    .stroke(Neo.danger, style: StrokeStyle(lineWidth: 4, lineCap: .round, dash: [6, 8]))
            case .pending:
                TimelineView(.animation(paused: reduceMotion)) { ctx in
                    Circle().trim(from: from + gap, to: to - gap)
                        .stroke(hue, style: StrokeStyle(lineWidth: 5, lineCap: .round, dash: [8, 9],
                                                        dashPhase: -ctx.date.timeIntervalSinceReferenceDate * 30))
                }
            }
        }
        .frame(width: 2 * radius, height: 2 * radius)
        .rotationEffect(.degrees(-90))
        .onAppear { drawn = state == .on ? 1 : 0 }
        .onChange(of: state) { _, new in
            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.7)) { drawn = new == .on ? 1 : 0 }
        }
    }
}

/// A part of the loop: a rounded tile with a hard shadow in its own colour while it works, grey while it doesn't.
private struct LoopNode<Icon: View>: View {
    var tone: Tone
    var live: Bool
    var size: CGFloat
    var label: String
    var labelAbove = false
    var labelShift: CGFloat = 0
    /// How far below the tile a bottom label sits (24 by default).
    var labelDrop: CGFloat = 24
    var ripple = false
    @ViewBuilder var icon: Icon

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: size * 0.3, style: .continuous)
        icon
            .foregroundStyle(Neo.ink)
            .opacity(live ? 1 : 0.4)
            .frame(width: size, height: size)
            .face(shape, fill: Neo.surface, width: Border.strong)
            .background(shape.fill(live ? tone.color : Neo.neutral).offset(x: 4, y: 4))
            .overlay {
                if ripple { TapRipple(shape: shape) }
            }
            .overlay(alignment: labelAbove ? .top : .bottom) {
                Text(label).neo(.label).foregroundStyle(Neo.inkMuted).fixedSize()
                    .offset(x: labelShift, y: labelAbove ? -22 : labelDrop)
            }
            .animation(Motion.standard, value: live)
    }
}

/// The cyan ring the Keyboard draws for a tap, on the iPhone node, once per tap the traffic delivers.
private struct TapRipple<S: Shape>: View {
    var shape: S
    var body: some View {
        TimelineView(.animation) { ctx in
            let q = (ctx.date.timeIntervalSinceReferenceDate / 0.6).truncatingRemainder(dividingBy: 1)
            shape.stroke(Tone.ai.color, lineWidth: 3).scaleEffect(1 + q * 0.5).opacity(1 - q)
        }
        .allowsHitTesting(false)
    }
}

/// The AI's traffic around the loop: cyan taps go computer → Keyboard → iPhone, magenta screen frames come back up.
private struct LoopTraffic: View {
    var radius: CGFloat
    var node: CGFloat

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 60)) { ctx in
            Canvas { g, size in
                let t = ctx.date.timeIntervalSinceReferenceDate
                let c = CGPoint(x: size.width / 2, y: size.height / 2)
                func at(_ deg: Double) -> CGPoint {
                    let a = deg * .pi / 180
                    return CGPoint(x: c.x + radius * sin(a), y: c.y - radius * cos(a))
                }
                // Hidden under the nodes for the first and last bit of each trip.
                for i in 0..<4 {
                    let q = (t / 2.4 + Double(i) / 4).truncatingRemainder(dividingBy: 1)
                    let p = at(240 * q)
                    let dot = Path(ellipseIn: CGRect(x: p.x - 6.5, y: p.y - 6.5, width: 13, height: 13))
                    g.fill(dot, with: .color(Tone.ai.color))
                    g.stroke(dot, with: .color(Neo.logoInk), lineWidth: 2)
                    let e = (t / 1.6 + Double(i) / 4).truncatingRemainder(dividingBy: 1)
                    let f = at(240 + 120 * e)
                    let tile = Path(roundedRect: CGRect(x: f.x - 5.5, y: f.y - 7.5, width: 11, height: 15), cornerRadius: 3)
                    g.fill(tile, with: .color(Neo.brandMid))
                    g.stroke(tile, with: .color(Neo.logoInk), lineWidth: 2)
                }
            }
        }
        .allowsHitTesting(false)
    }
}

// MARK: - The ring in words

/// The three links as lines, so the state never rests on colour alone: a bar in the link's colours (dashed when it's
/// down), what the link does, and how it stands.
struct LoopLinkList: View {
    struct Row: Identifiable {
        let id: String
        var state: LinkState
        var title: String
        var status: String
        var colors: [Color]
    }

    var rows: [Row]

    var body: some View {
        VStack(spacing: Space.s3) {
            ForEach(rows) { row in
                HStack(spacing: Space.s3) {
                    bar(row)
                    Text(row.title).neo(.smallStrong).foregroundStyle(row.state == .on ? Neo.ink : Neo.inkMuted)
                    Spacer(minLength: Space.s3)
                    Text(row.status).neo(.caption)
                        .foregroundStyle(row.state == .broken ? Neo.dangerText : Neo.inkMuted)
                        .lineLimit(1).minimumScaleFactor(0.8)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .animation(Motion.standard, value: rows.map(\.state))
    }

    @ViewBuilder private func bar(_ row: Row) -> some View {
        let shape = Capsule()
        Group {
            if row.state == .on {
                shape.fill(LinearGradient(colors: row.colors, startPoint: .leading, endPoint: .trailing))
                    .overlay(shape.strokeBorder(Neo.logoInk, lineWidth: 1.2))
            } else {
                shape.strokeBorder(row.state == .broken ? Neo.danger : Neo.neutral,
                                   style: StrokeStyle(lineWidth: 2, dash: row.state == .pending ? [4, 3] : [2, 3]))
            }
        }
        .frame(width: 28, height: 9)
    }
}
