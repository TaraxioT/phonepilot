# Neo: the Phonepilot design system

One neobrutalist system for the computer app (`web/`), the Phonepilot app for Android (`apps/android`) and the Phonepilot app
for iPhone (`apps/ios`). It replaces "Bench" (website) and "Board" (phone apps): "board" is a banned UI word now, and two
looks for one product added nothing (decision D-1 in `docs/decisions/2026-11-14-phones-first.md`).

- Tokens: [`tokens.json`](tokens.json). Change it first, then the platform files: web `web/src/styles.css`, Android
  `pb.app.ui.Theme.kt`, iOS `PhoneBridge/Theme.swift`. `tokens.json._migration` maps every old key to its new key.
- Icons: [`icons/`](icons/) (SVG sources, `icons/preview.png`).
- Checks: `node design/scripts/contrast.mjs` (contrast, must exit 0), `node design/scripts/icons-android.mjs`
  (regenerates the Android vector drawables in `apps/android/app/src/main/res/drawable/` from the SVGs).

## The idea: the screen and the Phonepilot Keyboard say the same thing

The Phonepilot Keyboard is a small board with a 72×40 screen and one RGB light. Neo makes every screen speak its language,
so the person never has to translate between the board on the desk and the app in their hand:

- **The status dot is the Keyboard's light.** Same colour, same motion, same meaning: blue breathing = waiting to be
  attached, amber pulse = connecting, green = ready, cyan flash = a tap or keystroke, purple sweep = switching phone,
  red = something went wrong (`statusDot` and `led` in tokens).
- **The stamp is the Keyboard's ✓/✗.** A finished step lands as a stamp, hard and fast, like the Keyboard's DONE stamp.
- **The tap marker is the Keyboard's tap echo.** Screenshots in the chat mark each tap with the same cyan ring the
  Keyboard draws on its own little screen.

That is the one loud idea. Everything around it stays quiet: white and near-black surfaces, ink outlines, one blue for
actions.

## Principles

1. **An app, not a web page.** Panes, not pages. Nothing scrolls the whole window; each pane scrolls on its own. State
   changes arrive live and in place: no reloads, no spinners where a stale value plus a live update will do.
2. **Icon first, then one plain line.** Every status is a glyph or dot plus a short sentence-case line ("Phonepilot Keyboard
   on iQOO"). Never colour alone: every coloured state also has a glyph or word.
3. **Plain words.** AI, Phone, Phonepilot Keyboard, Task, Routine. Buttons say what they do ("Attach Phonepilot Keyboard", "Use it here",
   "Stop"). Errors say what happened and what to do. Never show rig, device, board, bridge, hub, runner, token,
   pointer mode, touch/abs_mouse or IDs.
4. **Ink and hard shadows.** Outlines are solid; shadows are offset with zero blur; pressing a control pushes it into
   its shadow. No gradients, no blur, no glass.
5. **Colour means state.** Blue (`accent`) is the only action colour. Green, cyan, amber, red and purple only ever mean
   ready, working, needs attention, failed and switching.
6. **Motion mirrors the hardware and stops when asked.** Every animation has a reduced-motion variant in tokens.

## Words on screen

| Say | Never say |
|---|---|
| Phonepilot (the product, the website and the phone app; "the Phonepilot app" when the website is also meant) | Tappet, esp-auto, PhoneBridge |
| Phone, "iQOO", "iPhone" (the phone's name) | device, rig, handset id |
| Phonepilot Keyboard, "Phonepilot Keyboard F429"; "the Keyboard" after the first mention | Tappet Keyboard, Clicker, board, bridge, ESP, dongle, hub |
| AI, "the AI is working…" | agent, runner, model, bot |
| Task (one thing to do), Routine (a saved task) | run, recipe, job |
| Add phone, Attach Phonepilot Keyboard, Use it here, Detach | pair rig, bond, set active, unlink rig |
| Can see the screen | screen capture, broadcast extension, accessibility service (except in the OS step that opens it) |

Status lines are sentence case, no full stop: "Ready", "AI is working…", "Phonepilot Keyboard on iQOO", "Offline · seen
10:42".

## Tokens: how to use them

### Colour roles (`color.light`, `color.dark`)

| Role | Use it for |
|---|---|
| `canvas` | The window behind the panes; the phone apps' screen background |
| `surface` | Sidebar, right panel, cards, AI bubbles, the composer, sheets |
| `surfaceSunken` | The conversation pane, inputs' resting fill, system messages, hover on rows |
| `surfaceSelected` | The selected sidebar row; the selected item in pickers |
| `surfaceInverse` / `onSurfaceInverse` | Tooltips and the ⌘K hint only |
| `ink`, `inkMuted`, `inkSubtle` | Text: primary, secondary (activity lines, details), tertiary (times, placeholders) |
| `border`, `shadow` | Every outline and hard shadow |
| `focus` | The focus ring |
| `accent` / `onAccent` / `accentPressed` / `accentText` | Primary buttons, my bubbles, unread badges, links |
| `success`, `working`, `warning`, `danger`, `switching`, `neutral` | Fills: status dots, stamps, status badges, Stop |
| `on<Signal>` | Text and glyphs on that fill (always ink-dark; only `onAccent` is white) |
| `<signal>Text` | That state's colour used as text on a surface ("AI is working…" in `workingText`) |
| `bubbleMine`, `bubbleAi`, `bubbleSystem` (+ `on…`) | Chat bubbles |
| `screenBackdrop` | Behind every phone screenshot and live screen |
| `tapMarker`, `tapMarkerRing` | Tap markers on screenshots |

Rules:

- Text on a signal fill is always `on<Signal>`. Never put white on green, cyan, amber, red or purple.
- A signal colour as text uses `<signal>Text`, never the fill value (cyan text on white fails contrast).
- Dots and stamps always carry a `border` ring, so they meet 3:1 on any surface even when the fill is light.
- Themes: the computer follows the OS (`prefers-color-scheme`), with Settings → Theme: System / Light / Dark writing
  `data-theme="light|dark"` on `<html>`. Android follows `isSystemInDarkTheme()`; iOS follows the trait collection.
- In dark, borders are light (`#C3C9D6`) and shadows are a grey slab (`#4A5163`), so the hard shadow stays visible on
  a near-black canvas.

### Type (`type`)

One look on all three: a **wide, black display face** for titles and labels, a **very legible body face** for
everything people read, and a mono face for numbers that tick.

| | Computer | Android | iPhone |
|---|---|---|---|
| Display | Archivo, `wdth` 125, 800 | Archivo variable bundled in `res/font`, `FontVariation` wdth 125 / wght 800 (fallback: Archivo Black, downloadable) | SF Pro `.black`, `.expanded` |
| Body | Atkinson Hyperlegible Next | Atkinson Hyperlegible Next (downloadable) | SF Pro (Dynamic Type) |
| Mono | JetBrains Mono 500 | JetBrains Mono (downloadable) | SF Mono |

Scale (px = dp/sp = pt): `display` 32/36, `title` 22/28, `heading` 17/22 bold, `body` 16/23, `message` 15/21,
`small` 14/20, `caption` 12/16 medium, `label` 11/14 display face 800 uppercase +0.08 em, `mono` 12/16.

- Titles are sentence case. Only `label` is uppercase (card and section labels: "PHONEPILOT KEYBOARD", "LIVE SCREEN").
- Mono is for things that tick: step numbers ("Step 04"), elapsed time ("1:42"), shortcut hints ("⌘↵"). Never IDs.
- iOS: every style is relative to its `iosTextStyle` so it scales with Dynamic Type. Android: sizes are `sp`.

### Space, radius, border, shadow

- Space is a 4-based scale (`space.1` = 2 … `space.11` = 64). Gutters: 16 on phones and compact web, 24 on large.
- Radii: `xs` 4 (stamps, status badges, tap number tags), `sm` 8 (buttons, inputs, chips, avatars), `md` 12 (cards,
  screenshots, the live screen), `bubble` 16 with a 4 tail corner, `sheet` 20, `pill` (dots, unread badge).
- Borders: `thin` 1.5 (chips at rest, system messages, dividers inside a card), `default` 2 (bubbles, rows, inputs,
  buttons, pane edges), `strong` 2.5 (cards, composer, sheet top edge), `focus` 3 with a 2 offset.
- Shadows (hard, `[x, y]`, zero blur): `sm` 2/2 chips and icon buttons, `md` 3/3 buttons and bubbles, `lg` 4/4 cards
  and the composer, `xl` 6/6 dialogs. Rows, system messages and pane edges have no shadow. Pressed = `none`, moved by
  the shadow offset.

## Primitives

### Button

| Kind | Fill / text | Border / shadow | Used for |
|---|---|---|---|
| Primary | `accent` / `onAccent` | `default` / `md` | The one main action in a view: Send, Add phone, Attach Phonepilot Keyboard, Use it here |
| Secondary | `surface` / `ink` | `default` / `md` | Other actions: Detach, Cancel, Open Settings |
| Danger | `danger` / `onDanger` | `default` / `md` | Stop, and the confirm button of Remove phone |
| Ghost | none / `accentText` | none / none | Details, Show earlier steps, inline links |
| Icon | `surface` / `ink` | `default` / `sm`, 44 square | Panel toggle, ⌘K, close |

Sizes: `sm` 36 (inside cards and rows on the computer; hit area padded to 48), `md` 44 (computer default), `lg` 52
(phone primary actions, full width on compact phones). Label `smallStrong` (sm) or `bodyStrong` (md, lg); optional
leading 20 icon, 8 gap.

States: **rest**; **hover** (computer only: primary `accentPressed`, secondary `surfaceSunken`); **pressed** (moves by
the shadow offset, shadow `none`, `motion.patterns.press`); **focus** (3 `focus` ring, 2 offset, kept outside the
shadow); **disabled** (fill `surfaceSunken`, text and border `inkSubtle`, no shadow, no press); **busy** (label stays,
a 16 spinner replaces the leading icon, the button ignores presses; reduced motion: a static ring and "…").

### Status dot

12 (16 in headers), `pill`, fill from `statusDot.states.<state>.color`, 2 `border` ring; on top of an avatar it also
gets a 2 outer ring in the row's background so it separates from the screenshot. Motion follows the LED
(`led.patterns`), with on-screen opacity mapped into [0.35, 1] so the dot never vanishes.

| State | Colour | Motion | Line next to it |
|---|---|---|---|
| offline | `neutral` | none | "Offline · seen 10:42" |
| ready | `success` | none | "Ready" |
| working | `working` | flash on each tap or keystroke event (80 ms to full) | "AI is working…" |
| attaching | `accent` | breathe 3 s | "Attaching the Phonepilot Keyboard" / "Finish on the phone" |
| connecting | `warning` | pulse 1 s | "Connecting" |
| switching | `switching` | sweep 600 ms | "Switching to iPhone" |
| needsYou | `warning` | none | "Needs you" |
| error | `danger` | none | the error in a few words ("Phonepilot Keyboard offline") |

Reduced motion: no motion; the colour and the line carry the state. The dot is decorative to screen readers; the row's
label includes the line.

### Stamp

The square that shows a step's state; used by AI steps, setup steps and the done/failed header. 20 (`stamp`) in the
chat, 28 (`stampLarge`) in setup lists. Radius `xs`, 2 `border`, glyph 2-unit stroke in `on<Signal>`.

| State | Fill | Glyph |
|---|---|---|
| pending | `surface` | none |
| current | `working` | none; flashes on each tap/keystroke (`stepCurrent`) |
| done | `success` | ✓ |
| failed | `danger` | ✗ |
| needs you | `warning` | ! |
| skipped / not needed | `neutral` | – |

Entering done or failed plays `stepStamp` (scale 1.6 → 1, −8° → 0, 160 ms, `stamp` easing, shadow `sm` appears when
it lands).

### Badges

- **Unread**: `pill`, min 20×20, padding 0 6, `accent` / `onAccent`, `caption` 700, 1.5 `border`. "1"–"99", then
  "99+". Appears with `badgePop`.
- **Status badge**: height 20, radius `xs`, padding 0 6, `label` text, 1.5 `border`, signal fill + `on<Signal>`:
  Ready (success), Working (working), Needs you (warning), Failed (danger), Offline (neutral), No Phonepilot Keyboard (outline:
  `surface` fill, `ink` text).

### Chip (suggestion)

Height 32, radius `sm`, padding 0 12, `small` text, `surface` fill, 1.5 `border`, no shadow at rest; hover/focus: 2
`border` + `sm` shadow; pressed: no shadow. A chip fills the composer; it never sends.

### Card

`surface`, `strong` border, radius `md`, `lg` shadow, padding 16 (phones and the right panel) or 24 (computer
dialogs). Header row: `label` on the left, optional status badge or ghost action on the right, 12 below it.

### Mini screen (phone avatar)

32×56 (`size.avatar`), radius `sm`, 2 `border`, `screenBackdrop` fill, the phone's
latest screen frame `aspectFill`. Refreshes while visible, at most every 10 s per row, with `screenCrossfade`. Offline:
the last frame at 40% opacity, greyscale. No frame yet: the phone's platform glyph centred in `inkSubtle`. Status dot
on the bottom-right corner, centred on it.

### Tap marker

Drawn over screenshots and the live screen at the action's normalised coordinates.

- **Tap**: ring 28 diameter, 3 `tapMarker` stroke with a 1.5 `tapMarkerRing` outline both sides, 8 dot in the
  centre; a number tag (radius `xs`, `working` / `onWorking`, `mono` 12) at the ring's top-right when a screenshot has
  more than one action.
- **Long press**: two concentric rings (28 and 40).
- **Swipe**: a 4 streak in `tapMarker` with a 1.5 ring outline, from a start dot to an arrowhead.
- **Typing**: a 3×18 caret in `tapMarker` at the field, plus a tag "Typed".
- On the live screen the newest marker fades out over 1.2 s (`motion.duration.blink`); reduced motion: it stays until
  the next frame.

## The Phonepilot Keyboard glyph

The Phonepilot Keyboard drawn as the chip from the Phonepilot app icon: a rounded square with pins on the left and bottom, its
centre standing in for the little screen. 24×24 grid, 2-unit round strokes, `currentColor`. Works at 16 (sidebar),
24 (cards), 48 (empty states). See `icons/preview.png` (16 px ×6, 16 px dark ×6, 24 px ×4, 96 px).

| File | State | Meaning | Where |
|---|---|---|---|
| `icons/clicker.svg` | base | "the Phonepilot Keyboard" | Buttons ("Attach Phonepilot Keyboard"), titles, pickers |
| `icons/clicker-attached.svg` | attached here | Attached to this phone and serving it now. Filled centre (the screen is lit) + check at the top-right | Sidebar row, Phonepilot Keyboard card, phone home |
| `icons/clicker-elsewhere.svg` | on another phone | Attached, but serving another phone now. Outline centre + arrow out | Same; the line says "Phonepilot Keyboard on iQOO · Use it here" |
| `icons/clicker-none.svg` | none | No Phonepilot Keyboard attached. Empty chip, struck through | Same; the line says "No Phonepilot Keyboard" |

The state glyphs open the chip's top-right corner for the mark, so they read at 16 px without masks (and convert to
Android vector drawables one to one).

Colour: in a sidebar row the glyph is `ink` when attached here, `inkMuted` when on another phone, `inkSubtle` when
none. The glyph is never the only signal: the row's line or the card's text says the same thing in words, and the
glyph is hidden from screen readers.

**Android.** `node design/scripts/icons-android.mjs` writes the vector drawables straight into
`apps/android/app/src/main/res/drawable/ic_clicker*.xml` (24 dp, black, stroke 2, round caps and joins). Tint them in
Compose:
`Icon(painterResource(R.drawable.ic_clicker_attached), contentDescription = null, tint = Neo.colors.ink, modifier = Modifier.size(16.dp))`.
Rerun `node design/scripts/icons-android.mjs` after editing an SVG.

**iOS.** A SwiftUI `Shape` that draws the same paths (stroke 2/24 of the size, round caps and joins); the lit centre
is a filled shape on top. It behaves like an SF Symbol: it takes the foreground style and any size.

```swift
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
            path.move(to: p(12, 7))                                   // chip, top-right corner left open
            path.addArc(tangent1End: p(6, 7), tangent2End: p(6, 19), radius: 2 * s)
            path.addArc(tangent1End: p(6, 19), tangent2End: p(18, 19), radius: 2 * s)
            path.addArc(tangent1End: p(18, 19), tangent2End: p(18, 7), radius: 2 * s)
            path.addLine(to: p(18, 11.5))
            line([(2, 10.5), (6, 10.5)]); line([(2, 15.5), (6, 15.5)])
            line([(9, 19), (9, 22.5)]); line([(12, 19), (12, 22.5)]); line([(15, 19), (15, 22.5)])
            if state == .attached {
                line([(15, 5), (17.5, 7.5), (22.5, 2.5)])            // check
            } else {
                path.addRoundedRect(in: box(9.5, 10.5, 5, 5), cornerSize: CGSize(width: s, height: s))
                line([(17, 7), (22, 2)]); line([(17.5, 2), (22, 2), (22, 6.5)])   // arrow out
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
            line([(3, 3), (21, 21)])                                  // strike
        }
        return path
    }
}

private struct ClickerGlyphLitScreen: Shape {
    func path(in r: CGRect) -> Path {
        let s = r.width / 24
        return Path(roundedRect: CGRect(x: r.minX + 8.5 * s, y: r.minY + 9.5 * s, width: 7 * s, height: 7 * s),
                    cornerRadius: 1.5 * s)
    }
}
```

## Computer app

```
┌ sidebar 320 ───────────┬ conversation (surfaceSunken) ─────────────────┬ right panel 340 ───────┐
│ Phonepilot     [+ Add phone]│ ▯ iQOO  ● Ready · Phonepilot Keyboard F429 [⌘K][▣]│ LIVE SCREEN            │
│ ▯● iQOO        ⌁✓  10:42│───────────────────────────────────────────────│ ┌──────────┐           │
│    Sent the photo…   (2)│                    ┌───────────────────────┐  │ │  frame   │           │
│ ▯○ iPhone      ⌁↗       │                    │ Send the latest photo │  │ └──────────┘           │
│    Keyboard on iQOO     │                    └───────────────────────┘  │ PHONEPILOT KEYBOARD        │
│                         │ ┌───────────────────────────────┐             │ ⌁ Phonepilot Keyboard F429 │
│                         │ │ ■ Working · step 04       1:12 │             │ [Detach]               │
│                         │ │ ✓ Opened WhatsApp              │             │ ▸ Details              │
│                         │ │ ■ Tapping "Mum"         [▯]    │             │                        │
│                         │ └───────────────────────────────┘             │                        │
│                         │    ⌁ Phonepilot Keyboard attached · 10:42         │                        │
│ Routines                │ [Open WhatsApp] [Check battery]               │                        │
│ History                 │ ┌ Tell the AI what to do on iQOO ─────┐[Stop] │                        │
│ Settings                │ └─────────────────────────────────────┘       │                        │
└─────────────────────────┴───────────────────────────────────────────────┴────────────────────────┘
```

Window: `100dvh`, no page scroll, three panes with `default` borders between them (no gaps, no shadows). Sidebar and
right panel `surface`; conversation `surfaceSunken`. Widths in `layout.computer`. Below 1200 the right panel overlays
from the right (`paneToggle`), below 768 the app is one pane at a time (sidebar is the home list, a phone pushes its
conversation with `pagePush`, the right panel is a sheet).

Keys: ⌘K phone and command switcher, ⌘N new task (focuses the composer of the selected phone), ⌘Enter send,
Esc closes the top sheet, panel or switcher (never stops a task), ⌘. stops the task in progress. Show the keys in
tooltips and in the ⌘K list, in `mono`.

### Sidebar

- Top bar (56): wordmark "Phonepilot" in `title`, then **Add phone** (primary `sm`, leading "+").
- Phone rows, then a footer with Routines, History, Settings (44-tall nav rows: 20 icon + `bodyStrong`; the current one
  `surfaceSelected`).

**Phone row** (76 tall, padding 10 12, gap 12):

```
┌────┬───────────────────────────────┬──────────┐
│ ▯● │ iQOO                          │ 10:42    │   name: heading (bold when unread)
│    │ Sent the photo to Mum         │ ⌁✓  (2)  │   line: small inkMuted, one line, ellipsis
└────┴───────────────────────────────┴──────────┘   right: caption time; Phonepilot Keyboard glyph 16; unread badge
```

| State | What changes |
|---|---|
| rest | `surface`, no border |
| hover (computer) | `surfaceSunken` |
| pressed | `surfaceSunken`, avatar moves 1 down |
| selected | `surfaceSelected`, 2 `border` inset, no shadow |
| focus | 3 `focus` ring inset |
| unread | name 800, unread badge, time in `ink` |
| working | line = "AI is working…" in `workingText` with 3 mini typing squares (4×4); dot `working` |
| needs you | line = "Needs you: approve a step" in `warningText`; dot `needsYou` |
| no Phonepilot Keyboard | glyph `none`; line "No Phonepilot Keyboard" (unless there is a newer message) |
| Phonepilot Keyboard elsewhere | glyph `elsewhere`; line "Phonepilot Keyboard on iQOO" |
| offline | avatar dimmed, dot `offline`, line "Offline · seen 10:42" |

Line priority: working → needs you → error → the last message → the Phonepilot Keyboard line. Screen-reader label: "iQOO,
AI is working, Phonepilot Keyboard attached, 2 unread".

### Conversation header

56 tall, `surface`, `default` bottom border. No avatar (the live screen is in the right panel): the phone's name in
`title` and its status line (dot + "Ready · Phonepilot Keyboard F429") in `small`. Right: ⌘K and the panel toggle (icon buttons; the
toggle shows `surfaceSelected` while the panel is open).

### Messages

Column max width 760, centred; bubbles max 78% of the column (600). 8 between bubbles of the same sender, 16 between
senders; times in `caption` `inkSubtle` under the last bubble of a group.

**My message (a task).** Right-aligned. `bubbleMine` / `onBubbleMine`, `message` type, padding 10 14, radius `bubble`
with the bottom-right corner `bubbleTail`, `default` border, `md` shadow. States: **sending** (inserted at once,
optimistic; time replaced by "Sending…"), **sent** (time), **failed** (a `dangerText` line under it: "Not sent. Retry"
with Retry as a ghost button). Inserts with `messageInsert` (`mineFrom`: from the right).

**AI message (the answer).** Left-aligned. `bubbleAi` / `onBubbleAi`, same metrics, tail bottom-left. Text may carry
links (`accentText`, 2 underline) and lists. Long answers wrap; never truncate.

**AI working bubble.** Replaces the typing indicator as soon as the first step arrives; one per task; updates in place.

```
┌──────────────────────────────────────────┐
│ ● WORKING · STEP 04                 1:12 │  header: dot working, label, mono elapsed; 2 border-bottom thin
│ ✓ Opened WhatsApp                        │  rows: stamp 20 + message text; 8 gap; 10 padding
│ ✓ Searched for "Mum"            [▯]      │  [▯] = 24×42 screenshot thumb (radius xs, 1.5 border) → image bubble
│ ■ Tapping "Mum"                          │  current: stamp working, flashes per tap; text ink + "…"
│                         Show 6 earlier ▾ │  ghost, when more than 6 steps (shows the last 4)
└──────────────────────────────────────────┘
```

States: **working** (header dot `working`, "WORKING · STEP 04"); **needs you** (header `warning` stamp "NEEDS YOU",
a line saying what the AI wants to do, then **Allow** primary + **Don't allow** secondary); **done** (header success
stamp, "DONE · 9 STEPS · 1:42"; the answer follows as its own AI bubble; the step list folds to the header plus
"Show steps"); **failed** (danger stamp, "STOPPED", then a line saying what happened and what to do, e.g. "The Phonepilot
Keyboard is offline. Check that it is plugged in and on Wi-Fi, then try again." + **Try again**); **stopped by you** (neutral
stamp, "STOPPED BY YOU"). Each new step row inserts with `messageInsert` (no scale); each finished stamp plays
`stepStamp`.

**Image bubble (screenshot with taps).** Left-aligned under the step it belongs to. Frame 200 wide (160 on compact),
height from the image's aspect, radius `md`, `default` border, `md` shadow, `screenBackdrop` behind. Tap markers as
specified above. Caption under the frame in `caption` `inkMuted`: "After step 4 · tapped Mum". Tap or Enter opens it
full size in a sheet (computer: a dialog; `xl` shadow) with the markers and ← → between screenshots of the task.
Alt text: the caption. Loading: `screenBackdrop` block of the final size, no spinner; the image fades in with
`screenCrossfade`.

**System message.** Centred, max 80%. `bubbleSystem` fill, 1.5 `border`, radius `pill`, padding 4 10, `caption`
`onBubbleSystem`, a 16 leading glyph (Phonepilot Keyboard glyph state, phone, or a stamp-like 12 square), the time in
`inkSubtle`. Copy: "Phonepilot Keyboard attached · 10:42", "Phonepilot Keyboard moved to iPhone", "iQOO can show its screen to the AI",
"Setup: test tap done". No shadow; appears with the reduced `messageInsert` (fade) always.

**Typing indicator.** An AI bubble 56×36 holding three 6×6 squares (radius 1, `inkMuted`), `typing` motion. Shown from
Send until the first step or answer. Screen-reader text: "The AI is working". Reduced motion: still squares at 40/70/
100% opacity.

New messages: the list scrolls to them only if the reader is already at the bottom; otherwise a "New messages ↓" chip
(primary `sm`) floats 12 above the composer.

### Composer

Pinned to the bottom of the conversation pane; padding 12 16 16.

```
[Open WhatsApp] [Check the battery] [Turn on Wi-Fi]              ← chips row, 8 gap, scrolls sideways
┌──────────────────────────────────────────────────┬──────────┐
│ Tell the AI what to do on iQOO                   │ [Send]   │  ← 56 min, grows to 8 lines then scrolls
│                                                  │  ⌘↵      │
└──────────────────────────────────────────────────┴──────────┘
```

`surface`, `strong` border, radius `md`, `lg` shadow. Text `body`, placeholder `inkSubtle`
"Tell the AI what to do on <phone>". Send is primary `md` with a send icon; the "⌘↵" hint in `mono` `inkSubtle`
under it (hidden on touch screens).

| State | Composer |
|---|---|
| empty | Send disabled |
| has text | Send enabled; ⌘Enter sends |
| sending | the text moves into a "sending" bubble at once; the field clears |
| AI working | Send is replaced by **Stop** (danger `md`, square stop icon); the field still takes a draft; ⌘. stops |
| no Phonepilot Keyboard | the field is replaced by a banner card: Phonepilot Keyboard glyph none + "Attach a Phonepilot Keyboard so the AI can work on this phone" + **Attach Phonepilot Keyboard** (primary) |
| Phonepilot Keyboard on another phone | banner: glyph elsewhere + "Phonepilot Keyboard on iQOO" + **Use it here** (primary) |
| phone offline | banner: "iPhone is offline. Open Phonepilot on it." (no button) |
| focus | 3 `focus` ring outside the border |

Chips are suggestions for this phone (recent tasks and routines first, at most 4); hidden while the AI works.

### Right panel

`surface`, padding 16, sections 16 apart, scrolls on its own. Toggle with the header button; remembered per window.

1. **Live screen.** `label` "LIVE SCREEN" + a status: "Live" (dot `working`, flashes on each new frame) / "Paused"
   (panel hidden or window in the background: refresh stops) / "Offline · seen 10:42". Frame: the phone's aspect,
   max 60% of the panel height, radius `md`, `strong` border, `lg` shadow, `screenBackdrop`; new frames with
   `screenCrossfade`; the newest tap marker overlaid. No screen access yet: an empty frame with "Show screen to the AI
   on the iPhone" (or "Let the AI see the screen on the iQOO").
2. **Phonepilot Keyboard card** (a Card, label "PHONEPILOT KEYBOARD"):

   | State | Content | Actions |
   |---|---|---|
   | attached here, connected | glyph attached 24, "Phonepilot Keyboard F429", "Ready" | **Detach** (secondary sm) |
   | attached here, attaching | glyph attached, dot `attaching`, "Finish on the phone: tap Pair" | none (busy) |
   | attached here, not connected | glyph attached, `warningText` "Not connected. Open Phonepilot on iQOO." | **Detach** |
   | on another phone | glyph elsewhere, "Phonepilot Keyboard F429 is on iQOO" | **Use it here** (primary sm), **Detach** |
   | none | glyph none, "No Phonepilot Keyboard" | **Attach Phonepilot Keyboard** (primary sm) → picker sheet |
   | needs an update | the line "Update the Phonepilot Keyboard to 0.3.0 to switch between two iPhones" | none |

   Detach asks first (sheet): "Detach the Phonepilot Keyboard?" / "The AI can't tap on this phone until you attach a
   Phonepilot Keyboard again. The Keyboard stays paired, so that's quick." **Detach** (danger) / **Cancel**.
   The **Attach Phonepilot Keyboard picker** lists the account's Phonepilot Keyboards (row: glyph, name, line "On iQOO" / "Not attached" /
   "Offline"); picking one starts the attach and the card switches to "attaching".
3. **Details** (collapsed disclosure, ghost row "Details ▸"): kind (Android / iPhone), Phonepilot app version, Phonepilot
   Keyboard version, last seen, **Rename**, **Remove phone** (danger ghost, asks first). No IDs.

### First run

- No phones: the sidebar shows only the top bar and **Add phone**. The conversation pane shows one centred Card
  (max 420, padding 32): a 48 phone glyph, "Add your first phone" (`display`), "Scan a code with the phone's camera.
  It takes about a minute." (`body` `inkMuted`), **Add phone** (primary `lg`). Nothing else.
- **Add phone** opens a dialog (≥ 768) or sheet (< 768): QR on `qrTile` (220, `strong` border), "Scan with the phone's
  camera", then the setup step list below it, ticking live as the phone reports each step.
- First phone, no Phonepilot Keyboard: the composer's "no Phonepilot Keyboard" banner reads "Attach a Phonepilot Keyboard so the
  AI can tap" with **Attach Phonepilot Keyboard**.
- Settings shows "Desktop app coming soon" as a plain line.

## Phone apps (Phonepilot)

Background `canvas`; cards `surface`. Title "Phonepilot" in `display` (iOS large title that collapses into the bar
on scroll; Android a large top app bar that collapses).

### Home (after setup)

Compact (< 600): one column, gutter 16, cards 16 apart. Large (≥ 600; tablets, unfolded foldables, landscape): two
columns, gutter 24, max content 560 per column: **This phone** and **Phonepilot Keyboard** on the left, **What the AI is doing
now** and **Details** on the right.

1. **This phone** (Card, label "THIS PHONE"): rows of stamp `stamp` + text: ✓ "Linked to Phonepilot", ✓ "AI can see the
   screen". A row that is not done shows its action instead of the stamp's ✓: "Let the AI see the screen" (Android),
   "Show screen to the AI" (iPhone: opens the broadcast picker), "Turn on AssistiveTouch" (iPhone: **Open Settings**).
2. **Phonepilot Keyboard** (Card, label "PHONEPILOT KEYBOARD"): glyph 24 + name in `heading` + line, then the action full width (`lg`):
   - attached and connected: "Attached · connected", no action;
   - attached, finishing: "Finish attaching the Phonepilot Keyboard", **Finish** (Android: system bond prompt; iPhone: the
     Settings → Bluetooth step);
   - on another phone: "Phonepilot Keyboard on iQOO", **Use it here**;
   - none: "No Phonepilot Keyboard", **Attach Phonepilot Keyboard**;
   - a firmware limit: the plain line "Update the Phonepilot Keyboard to 0.3.0 to …" under the state.
3. **What the AI is doing now** (Card, label "THE AI"): idle: "Nothing right now" in `inkMuted`. Working: dot
   `working` + the task in `bodyStrong` (2 lines max), then the current step with its stamp, then "Step 04 · 1:12" in
   `mono`. Done in the last 10 minutes: success stamp + "Done: Sent the photo to Mum". Mirrored live from the computer.
4. **Details** (collapsed row): Phonepilot Keyboard version, Wi-Fi network of the Keyboard, app version, **Detach
   Phonepilot Keyboard**,
   **Unlink this phone** (danger, asks first).

### Setup step list

Used by the phone's setup flow and by the computer's Add phone sheet (same steps, same words).

```
 ■  Linked to Phonepilot                   done
 ┃
 ■  AI can see the screen              current   [Let the AI see the screen]
 ┆
 □  Phonepilot Keyboard found              pending
```

Rows: `stampLarge` 28 + title `heading` + detail `small` `inkMuted` + optional action (secondary `md`, or primary
`lg` full width when it is the next thing to do). A 2.5 line joins the stamps' centres: `border` colour up to the
current step, `neutral` after it. Step words:

| Step | Title | Done detail | Failed detail |
|---|---|---|---|
| linked | Linked to Phonepilot | "Linked as iQOO" | "This link expired. Make a new one on the computer." |
| screen | AI can see the screen | | "Screen sharing stopped. Start it again." |
| permissions | Notifications on (Android) / AssistiveTouch on (iPhone) | | |
| clicker_found | Phonepilot Keyboard found | "Phonepilot Keyboard F429" | "No Phonepilot Keyboard nearby. Plug it in and keep it close." |
| clicker_connected | Phonepilot Keyboard connected | | "Bluetooth pairing didn't finish. Try again." |
| clicker_wifi | Phonepilot Keyboard on Wi-Fi | network name | "Wrong Wi-Fi password, or the network is out of reach." |
| clicker_online | Phonepilot Keyboard online | | "The Phonepilot Keyboard can't reach Phonepilot. Check the Wi-Fi." |
| test_tap | Test tap | "Tapped" | "The test tap didn't land. Try again." |
| ready | Ready | | |

A step that isn't needed (a Phonepilot Keyboard already online skips Wi-Fi) shows the `skipped` stamp and "Not needed". The
current step's stamp is `working`; a finished one plays `stepStamp` with the setup haptic.

### Sheets

- **iPhone:** native sheets (`.presentationDetents([.medium, .large])`, drag indicator visible), background
  `surface`, a 2.5 `border` line along the top edge, content padding 16, primary action pinned to the bottom above the
  home indicator. Dismiss by swipe or a **Cancel** / close button in the top-left.
- **Android:** `ModalBottomSheet`, top radius `sheet`, `strong` top border, drag handle 32×4 `inkSubtle`, predictive
  back drags the sheet down with the gesture.
- **Computer:** below 768 a bottom sheet (`sheetEnter`/`sheetExit`, scrim `scrim`); at 768 and up a centred dialog
  (radius `md`, `strong` border, `xl` shadow, max 520), same motion with `fast` fade + 8 rise. Esc closes; focus is
  trapped and returns to the opener.

## Motion

All values in `tokens.json motion`. Easings: `standard` [0.2, 0, 0, 1], `out` [0.16, 1, 0.3, 1], `in` [0.4, 0, 1, 1],
`stamp` [0.6, 0, 0.9, 0.4] (accelerates into the landing, no bounce), `sheet` [0.32, 0.72, 0, 1], `linear`.

| Pattern | Motion | Reduced motion |
|---|---|---|
| press | down 90 ms `standard` by the shadow offset, shadow to none; up 140 ms `out` | same offset, no transition |
| messageInsert | 220 ms `out`, opacity 0 → 1, y +8 → 0, scale 0.98 → 1 (mine: x +12 → 0); 40 ms stagger, max 4 | opacity only, 120 ms linear |
| typing | 3 squares rise 3 and drop over 150 ms, 150 ms apart, cycle 1200 ms | still squares at 40/70/100% |
| screenCrossfade | new frame fades in over the old, 180 ms linear | instant swap |
| stepStamp | 160 ms `stamp`: scale 1.6 → 1, −8° → 0, opacity 0 → 1; `sm` shadow on landing | instant |
| stepCurrent | stamp flashes (80 ms) on each tap/keystroke event | no flash |
| sheetEnter / sheetExit | 300 ms `sheet` from below / 220 ms `in` down; scrim 200 ms linear | 120 ms fade |
| pagePush / pagePop | 280 / 240 ms `standard`, incoming x 100% → 0, outgoing −25% and dimmed 8% | 120 ms crossfade |
| paneToggle | 220 ms `standard` (width at ≥ 1200, slide at 768–1199) | instant |
| badgePop | 160 ms `out`, scale 0.6 → 1 | instant |
| status dot | the LED pattern of its state (breathe 3 s, pulse 1 s, sweep 600 ms, flash 80 ms) | static |

Rules: only live events animate (opening a conversation or loading history never does); nothing loops except the
typing squares, the status dot and the working stamp; no animation blocks input.

Reduced motion is read from `prefers-reduced-motion` (computer), `ValueAnimator.areAnimatorsEnabled()` (false when
`Settings.Global.ANIMATOR_DURATION_SCALE` is 0, i.e. Remove animations) (Android) and `@Environment(\.accessibilityReduceMotion)` (iOS).

## Platform notes

### iPhone

- **Safe areas:** content respects all safe areas; backgrounds (`canvas`) extend under them. The top bar never draws
  behind the Dynamic Island or the notch; the large title starts below it and collapses on scroll. Bottom actions sit
  above the home indicator (safe-area inset + 16).
- **Navigation:** `NavigationStack` with the system push and interactive swipe-back; never disable swipe-back.
  Settings steps (AssistiveTouch, Bluetooth) open with `UIApplication.openSettingsURLString` where allowed and say the
  exact path otherwise ("Settings → Accessibility → Touch → AssistiveTouch").
- **Sheets:** native detents (above). The AccessorySetupKit picker and the broadcast picker are system UI; Neo frames
  the step around them, it never imitates them.
- **Haptics:** primary action `UIImpactFeedbackGenerator(.light)`; setup step done `.rigid`; task done
  `UINotificationFeedbackGenerator .success`; failed `.error`; Use it here `.selectionChanged`. None for AI steps.
- **Type:** Dynamic Type through accessibility sizes; cards grow, rows wrap, buttons go full width. Display uses
  `.system(.largeTitle, weight: .black).width(.expanded)`.
- **Dark mode:** the `color.dark` set through a dynamic `UIColor { traits in … }` per role.

### Android

- **Edge to edge:** `enableEdgeToEdge()`; transparent status and navigation bars; content padded with
  `WindowInsets.safeDrawing`; `canvas` drawn under the bars; bottom actions above the gesture bar.
- **Predictive back:** `android:enableOnBackInvokedCallback="true"`; system back-to-home and cross-activity animations;
  in-app pushes and sheets follow the gesture with `PredictiveBackHandler` (screen scales to 0.95 and shifts 8 with
  progress; sheets slide down). Reduced motion: no following, back completes with a fade.
- **Haptics:** `HapticFeedbackConstants.CONFIRM` (setup step done, task done), `REJECT` (failed), `CONTEXT_CLICK`
  (primary actions); on API < 30 use `VIRTUAL_KEY` / `LONG_PRESS`.
- **Bluetooth prompt and Settings:** system UI; Neo shows the step and the one thing to tap.
- **Type:** sp sizes; the display face via `FontVariation.Settings(FontVariation.width(125f), FontVariation.weight(800))`
  on the bundled Archivo variable font (minSdk 29 supports it); Archivo Black (downloadable) only if the bundled
  font fails to load.
- **Material mapping:** `colorScheme.primary = accent`, `onPrimary = onAccent`, `surface = surface`,
  `background = canvas`, `error = danger`, `onError = onDanger`, `outline = border`; Neo composables draw borders and
  shadows themselves (no elevation shadows anywhere).

### Computer

- CSS custom properties per role in kebab case (`--surface`, `--on-accent`, `--working-text`, `--space-5`,
  `--radius-md`, `--shadow-lg`, `--dur-press`, `--ease-standard`), dark values under
  `@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { … } }` and `:root[data-theme="dark"]`.
- Fonts from Google Fonts with `display=swap` (`type.faces.*.web.googleFonts`).
- Icons: Lucide (2 stroke, round) on the computer, Material Symbols Rounded (weight 500) on Android, SF Symbols
  (semibold) on iPhone; the Phonepilot Keyboard glyph is ours everywhere.
- Notifications when a task finishes while the window is in the background: "Done on iQOO: Sent the photo to Mum" /
  "Stopped on iQOO: the Phonepilot Keyboard is offline".

## Accessibility

- Contrast: every text pair ≥ 4.5:1 and every border, focus ring and marker ≥ 3:1, in both themes. The table below
  is printed by `node design/scripts/contrast.mjs --md`; result **88/88 pairs pass**.
- Touch targets ≥ 48 (`size.touchTarget`); compact buttons pad their hit area.
- Focus is always visible: 3 `focus` ring, 2 offset, outside any shadow. Keyboard order on the computer: sidebar →
  conversation → composer → right panel.
- Live regions: the working bubble's header ("Working, step 4") is a polite live region; finished tasks announce
  "Done" or "Stopped" once. Steps don't announce one by one.
- Never colour alone: dots, stamps and glyphs always pair with a word.

| Text on background | light | dark |
|---|---:|---:|
| `ink` on `surface` | 18.58 (#111318 on #FFFFFF) | 15.52 (#EEF1F7 on #161922) |
| `ink` on `surfaceSunken` | 17.01 (#111318 on #F3F5F8) | 16.42 (#EEF1F7 on #10131A) |
| `ink` on `canvas` | 15.56 (#111318 on #E8EBF1) | 17.06 (#EEF1F7 on #0C0E13) |
| `ink` on `surfaceSelected` | 14.77 (#111318 on #DCE5FF) | 12.81 (#EEF1F7 on #1C2849) |
| `inkMuted` on `surface` | 8.04 (#4A5061 on #FFFFFF) | 8.25 (#AAB2C3 on #161922) |
| `inkMuted` on `surfaceSunken` | 7.36 (#4A5061 on #F3F5F8) | 8.73 (#AAB2C3 on #10131A) |
| `inkMuted` on `canvas` | 6.73 (#4A5061 on #E8EBF1) | 9.07 (#AAB2C3 on #0C0E13) |
| `inkMuted` on `surfaceSelected` | 6.39 (#4A5061 on #DCE5FF) | 6.81 (#AAB2C3 on #1C2849) |
| `inkSubtle` on `surface` | 5.92 (#5D6476 on #FFFFFF) | 5.85 (#8D95A8 on #161922) |
| `inkSubtle` on `surfaceSunken` | 5.42 (#5D6476 on #F3F5F8) | 6.19 (#8D95A8 on #10131A) |
| `inkSubtle` on `surfaceSelected` | 4.70 (#5D6476 on #DCE5FF) | 4.83 (#8D95A8 on #1C2849) |
| `onSurfaceInverse` on `surfaceInverse` | 16.74 (#F1F3F8 on #111318) | 16.74 (#111318 on #F1F3F8) |
| `onAccent` on `accent` | 5.17 (#FFFFFF on #2563EB) | 5.17 (#FFFFFF on #2563EB) |
| `onAccent` on `accentPressed` | 6.81 (#FFFFFF on #1D4FD0) | 6.81 (#FFFFFF on #1D4FD0) |
| `accentText` on `surface` | 6.70 (#1D4ED8 on #FFFFFF) | 8.40 (#8AB4FF on #161922) |
| `accentText` on `surfaceSunken` | 6.14 (#1D4ED8 on #F3F5F8) | 8.90 (#8AB4FF on #10131A) |
| `onSuccess` on `success` | 9.63 (#111318 on #2BD576) | 10.00 (#0C0E13 on #2BD576) |
| `successText` on `surface` | 5.44 (#0A7A3C on #FFFFFF) | 9.10 (#2BD576 on #161922) |
| `successText` on `surfaceSunken` | 4.98 (#0A7A3C on #F3F5F8) | 9.63 (#2BD576 on #10131A) |
| `onWorking` on `working` | 10.28 (#111318 on #22D3EE) | 10.68 (#0C0E13 on #22D3EE) |
| `workingText` on `surface` | 5.86 (#0B6E85 on #FFFFFF) | 9.71 (#22D3EE on #161922) |
| `workingText` on `surfaceSunken` | 5.37 (#0B6E85 on #F3F5F8) | 10.28 (#22D3EE on #10131A) |
| `workingText` on `surfaceSelected` | 4.66 (#0B6E85 on #DCE5FF) | 8.02 (#22D3EE on #1C2849) |
| `onWarning` on `warning` | 10.19 (#111318 on #F2B632) | 10.58 (#0C0E13 on #F2B632) |
| `warningText` on `surface` | 6.04 (#8A5800 on #FFFFFF) | 9.62 (#F2B632 on #161922) |
| `warningText` on `surfaceSunken` | 5.53 (#8A5800 on #F3F5F8) | 10.19 (#F2B632 on #10131A) |
| `onDanger` on `danger` | 6.09 (#111318 on #FF5A5F) | 6.32 (#0C0E13 on #FF5A5F) |
| `dangerText` on `surface` | 5.96 (#C21F2C on #FFFFFF) | 6.67 (#FF7378 on #161922) |
| `dangerText` on `surfaceSunken` | 5.45 (#C21F2C on #F3F5F8) | 7.06 (#FF7378 on #10131A) |
| `onSwitching` on `switching` | 4.70 (#111318 on #A855F7) | 4.88 (#0C0E13 on #A855F7) |
| `switchingText` on `surface` | 6.96 (#7A2BC9 on #FFFFFF) | 6.64 (#C084FC on #161922) |
| `switchingText` on `surfaceSunken` | 6.37 (#7A2BC9 on #F3F5F8) | 7.03 (#C084FC on #10131A) |
| `onNeutral` on `neutral` | 7.09 (#111318 on #9AA0AE) | 5.82 (#EEF1F7 on #565D6E) |
| `onBubbleMine` on `bubbleMine` | 5.17 (#FFFFFF on #2563EB) | 5.17 (#FFFFFF on #2563EB) |
| `onBubbleAi` on `bubbleAi` | 18.58 (#111318 on #FFFFFF) | 15.52 (#EEF1F7 on #161922) |
| `onBubbleSystem` on `bubbleSystem` | 7.36 (#4A5061 on #F3F5F8) | 8.73 (#AAB2C3 on #10131A) |

| Non-text on background (≥ 3:1) | light | dark |
|---|---:|---:|
| `border` on `surface` | 18.58 (#111318 on #FFFFFF) | 10.57 (#C3C9D6 on #161922) |
| `border` on `surfaceSunken` | 17.01 (#111318 on #F3F5F8) | 11.19 (#C3C9D6 on #10131A) |
| `border` on `canvas` | 15.56 (#111318 on #E8EBF1) | 11.62 (#C3C9D6 on #0C0E13) |
| `focus` on `surface` | 5.17 (#2563EB on #FFFFFF) | 8.40 (#8AB4FF on #161922) |
| `focus` on `surfaceSunken` | 4.73 (#2563EB on #F3F5F8) | 8.90 (#8AB4FF on #10131A) |
| `focus` on `canvas` | 4.33 (#2563EB on #E8EBF1) | 9.24 (#8AB4FF on #0C0E13) |
| `tapMarker` on `screenBackdrop` | 10.75 (#22D3EE on #0B0D12) | 11.21 (#22D3EE on #05060A) |
| `tapMarkerRing` on `tapMarker` | 10.28 (#111318 on #22D3EE) | 10.68 (#0C0E13 on #22D3EE) |

## The Phonepilot Keyboard's light (LED language)

In `tokens.json led`, matching the firmware (`firmware/src/ui/Led.h`, D-10). Brightness capped at 40/255 per channel.

| State | Colour | Pattern |
|---|---|---|
| waiting to be attached | blue #2563EB | breathe: 3000 ms raised cosine, 8% → 100% |
| connecting (Wi-Fi, server, updating) | amber #F2B632 | pulse: full at the start of each 1000 ms, linear fade to off over 400 ms |
| ready (also the base while the AI works) | green #2BD576 | solid at 35% |
| each tap / swipe / long press | cyan #22D3EE | flash 80 ms over the base |
| each keystroke | cyan #22D3EE | flash min(80 ms, half the per-character time) per character |
| switching phone | purple #A855F7 | sweep: 600 ms triangle 0 → 1 → 0 |
| task done | green #2BD576 | double blink: 120 on, 120 off, ×2 |
| task failed | red #FF5A5F | double blink: 120 on, 120 off, ×2 |
| error | red #FF5A5F | 200 on / 200 off × n, then 1200 off: n = 1 Wi-Fi, 2 server, 3 update; solid = B held for reset |

Overlays win over the base in this order: done/failed, tap, keystroke, then the state's pattern.
