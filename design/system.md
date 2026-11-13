# esp-auto design: two neobrutalist identities

The website and the PhoneBridge phone app share one structural language, **neobrutalism**, but each has its own
palette and character, because they do different jobs.

| | Website **"Bench"** | Phone app **"Board"** |
|---|---|---|
| Job | Give the phone a task from anywhere and watch it happen | Live on the driven phone: pair, set up, show status |
| Metaphor | The maker's self-healing cutting mat: tasks are cards laid on the bench | The PCB itself: purple solder mask, gold pads, silkscreen labels |
| Ground | Cutting-mat green with a printed grid | Solder-mask purple |
| Signature | The mat: a 24 px grid with ruler ticks along the top edge; cards sit on it with hard shadows | The trace: setup steps are gold pads joined by a copper trace that fills in as each step completes |

Tokens live in [`tokens.json`](tokens.json) under `web` and `app`. Web maps them in `web/src/styles.css`; Android in
`pb.app.ui.Theme.kt`; iOS in `PhoneBridge/Theme.swift`. Change `tokens.json` first.

## Shared neobrutalist rules (both identities)

- **Ink outlines.** Every card, button, input, chip and lamp has a solid ink border (web 2.5 px, app 2.5 dp). No hairlines, no grey borders.
- **Hard shadows.** Offset, zero-blur shadows in ink: 4/4 for cards, 3/3 for buttons and inputs. Never blurred, never coloured gradients.
- **Physical press.** Pressing a button moves it by the shadow offset and drops the shadow to 0 (100 ms). Disabled: no shadow, 45% ink border, flat fill.
- **Flat, saturated fills.** Colour is used in solid blocks, not tints or gradients. Text on a fill always meets 4.5:1.
- **Small radii.** Web 4 px, app 6 dp. Pills only for lamps.
- **Big type, few words.** One loud display face, used for titles and big labels only; a sturdy body face; a mono face for IDs, coordinates and logs.
- **Lamps stay.** Status is still a lamp + label + value, now a bordered square (web) or a gold pad (app).
- **Motion:** only the press, a lamp blink for "working" (1.2 s steps, not a smooth pulse), and the trace fill in the app. Reduced motion: no blink, no fill animation.
- **Focus:** 3 px solid outline in the identity's focus colour, offset 2 px.

## Website: "Bench"

You sit at a workbench and hand the phone a job. The page is the cutting mat; everything you act on is a card on it.

- **Mat** `#1F6F4A` is the page ground, with a `#2C8A5D` 24 px grid and, along the top edge under the bar, ruler ticks
  every 24 px (long tick every 5th). Page titles sit directly on the mat in white.
- **Cards** are white (`#FFFFFF`) with ink borders and 4/4 ink shadows.
- **Jumper-wire colours** do the work: **blue** `#2563EB` is the one action colour (Send, Add phone, Open);
  **red** `#E23D28` is Stop and errors only; **yellow** `#FFC93C` is "running / needs attention"; **mat green** is ok.
- **Type:** display **Big Shoulders Display** 800, uppercase, tight (titles, the task box prompt, big numbers);
  body **Schibsted Grotesk** 400/600; mono **Martian Mono** (run ids, coordinates, links).
- **Signature moment:** the task box is the biggest card on the mat, with the prompt "WHAT SHOULD YOUR PHONE DO?" in
  the display face and a full-width blue Send that presses into the mat.
- Single theme (the mat is the identity); `prefers-color-scheme` does not switch it.

## Phone app: "Board"

The app lives on the phone the board drives, so it looks like the board: a purple PCB with gold pads and white
silkscreen.

- **Ground** solder-mask purple `#4B2A86`; deeper panels `#341C61`.
- **Silkscreen** `#F6F2FF` for cards and text on purple; **ink** `#140B26` for borders, shadows and text on silk.
- **Gold** `#F2B632` (ENIG pads) is the one action colour: primary buttons, completed pads and the filled trace.
- **Cyan** `#22D3EE` (the tap from the app icon) means live / working. **ok** `#2BD576`, **danger** `#FF5A5F`,
  **off** `#8C7FB0`.
- **Type:** Android display **Chakra Petch** 700 (angular, silkscreen-like) for titles and legends, body
  **Atkinson Hyperlegible**, mono **JetBrains Mono**, all as Google downloadable fonts. iOS: display = SF Pro,
  `.black` weight, `.expanded` width; body SF Pro; mono SF Mono.
- **Signature:** the setup checklist is a vertical copper trace on the purple board. Each step is a square gold pad
  with a via hole; done pads are solid gold, the current pad blinks cyan, future pads are outlines. The trace between
  pads fills gold as steps complete. Status rows reuse the pad as their lamp.
- Dark purple only.

## Setup and login flow (unchanged)

Website "Add phone" → QR of `pairingLink` → scan with the camera → PhoneBridge pairs → the checklist runs itself,
stopping only where the OS needs a tap. On Android 11+, screenshots come from the accessibility service, so there is
no screen-sharing step; iOS still needs its broadcast.
