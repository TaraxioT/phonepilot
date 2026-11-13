# PhoneBridge design system: "Console"

One design language for the website (`web/`), the Android app (`apps/android/`) and the iOS app (`apps/ios/`).
Tokens live in [`tokens.json`](tokens.json); each platform maps them by hand (web: CSS custom properties in
`web/src/styles.css`; Android: `pb.app.ui.Theme.kt`; iOS: `PhoneBridge/Theme.swift`). Change a value in `tokens.json`
first, then in all three.

## The idea

esp-auto is a remote control for a real phone. The UI should read like a calm instrument console: dark,
flat, quiet, with state shown by small indicator lamps and short condensed legends, and one bright accent, the cyan
"tap" from the app icon, for the thing you can do next. Nothing decorative competes with the live phone screen.

- **Flat and dark-first.** Navy ground from the brand icon. Surfaces are separated by a 1 px line and a small step in
  lightness, never by drop shadows. Light mode exists on the web (same roles, light values); the apps are dark only.
- **One accent.** Cyan is the only action colour: primary buttons, the live/working state, focus rings, links. Violet
  means "the board" and nothing else. Status colours (ok, warn, danger) appear only in lamps, badges and errors.
- **Lamps, not banners.** Every live thing (board, Wi-Fi, cloud, phone, runner, screen sharing) is a lamp: a 10 px dot
  plus a legend and a short value ("Board · online"). A lamp pulses only while something is in progress.
- **Legends.** Section labels and small captions use the condensed legend face in uppercase with wide tracking, like
  silkscreen on hardware. Body text stays hyperlegible.
- **Big, few, obvious.** Minimum touch target 48 px/dp. One primary button per screen. Steps that can finish on their
  own advance on their own; the user only ever presses something when a decision or a system dialog needs them.
- **Motion is information.** 150–200 ms ease-out for state changes; a 1.6 s lamp pulse for "working". No parallax, no
  bouncing, respects reduced-motion.

Why not neumorphism or glass: both depend on soft shadows and translucency, which lose contrast on dark grounds and on
outdoor phone screens, and render differently on each platform. Flat surfaces with lamps keep state legible at a glance
and look the same in CSS, Compose and SwiftUI.

## Roles (see tokens.json for values)

| Role | Use |
|---|---|
| `ground` | Page / screen background |
| `surface` | Cards, sheets, list groups |
| `surface2` | Inputs, pressed rows, nested panels |
| `line` | 1 px borders and dividers |
| `ink` / `ink2` | Primary / secondary text |
| `accent` / `onAccent` | The one action colour and text on it |
| `board` | Anything about the ESP32 board |
| `ok` / `warn` / `danger` | Lamps, badges, errors. `danger` also for the guarded Stop |
| `lampOff` | A lamp that is off / unknown |
| `brandGradient` | Only on the welcome/pairing hero and the "Ready" screen |

## Type

| Style | Face | Size / line (px) | Weight | Notes |
|---|---|---|---|---|
| display | body face | 32 / 38 | 600 | One per screen at most |
| title | body face | 22 / 28 | 600 | Screen and card titles |
| body | body face | 16 / 24 | 400 | |
| small | body face | 14 / 20 | 400 | Secondary values |
| legend | legend face | 12 / 16 | 600 | UPPERCASE, tracking 0.08em |
| mono | mono face | 13 / 18 | 400 | IDs, coordinates, logs |

Faces: legend = Barlow Semi Condensed, body = Atkinson Hyperlegible, mono = IBM Plex Mono. Web bundles them
(@fontsource). Android loads them as Google downloadable fonts (no bundled files). iOS uses the system faces with the
same roles: legend = SF Pro, `.fontWidth(.condensed)`, semibold, uppercase; body = SF Pro; mono = SF Mono.

## Shape and space

Radii: `sm` 8 (inputs, chips), `md` 12 (buttons, rows), `lg` 20 (cards, sheets), `pill` 999 (lamps, badges).
Spacing scale: 4, 8, 12, 16, 24, 32, 48. Screen padding 16 (phone) / 24 (tablet, desktop). Cards: `surface`, 1 px `line`
border, radius `lg`, padding 16.

## Components (same names on every platform)

- **PrimaryButton**: filled `accent`, `onAccent` text, radius `md`, height 52, full width on phones. One per screen.
- **SecondaryButton**: transparent, 1 px `line`, `ink` text.
- **GuardedButton**: `danger`; needs a confirm (press-and-hold or a second tap) — used only for Stop.
- **Card**: as above. Title in `title`, an optional legend above it.
- **Lamp**: dot (10 px, `pill`) + legend + optional value. States: ok, warn, danger, off, working (accent, pulsing).
- **StatusRow**: Lamp + label + value + an optional trailing one-tap fix ("Fix", "Resume").
- **Checklist**: the setup flow. A vertical list of StatusRows that tick themselves (`ok`) as each step completes; the
  current step shows its one action inline. No separate pages per step, no Back/Continue unless a choice is needed.
- **QrPanel**: a white tile (QR needs light quiet zone) on `surface`, with the link text under it in `mono` and a lamp
  that turns `ok` the moment the phone connects.

## Setup and login: the flow every platform follows

1. Website: **Add phone** (one click, no form) shows a QrPanel with `pairingLink`.
2. Phone: scan it with the **camera app**. The link opens PhoneBridge directly (App Link / Universal Link). A known
   origin pairs at once, with no confirm screen; the website's lamp turns ok within a second.
3. The app runs the Checklist by itself, stopping only for what the OS insists a human taps: permission dialogs (asked
   back to back from one "Allow" press), Bluetooth pairing, the Wi-Fi password (current network preselected), the
   accessibility toggle (deep-linked), and the screen-sharing consent. The test tap runs automatically.
4. Done: the app shows "Ready — give it tasks on the website" and the website page shows the phone online.
