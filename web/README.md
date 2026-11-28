# @phonepilot/web

Phonepilot for your computer: an app-like messaging window. Your phones down the side, one conversation per phone (your
tasks are your messages, the AI's steps and screenshots stream in), the composer at the bottom, the phone's live screen
and its Phonepilot Keyboard on the right. React 19 + Vite + React Router + TanStack Query, served by the Worker's `ASSETS` binding
from `web/dist`, behind Cloudflare Access (`/pair` is public).

```bash
pnpm --filter ./web dev        # http://localhost:5178 with the onboarding simulator (VITE_MOCKS=0: proxy /api to wrangler dev on :8787)
pnpm --filter ./web test       # vitest + Testing Library, against the same mock backend
pnpm --filter ./web e2e        # Playwright: the onboarding story at desktop width, the compact layout at 375 px
pnpm --filter ./web build      # writes web/dist (git-ignored build output)
```

## The simulator (dev server only)

The dev server runs an in-memory backend (`src/mocks/`: `db.ts`, `handlers.ts`, `sim.ts`) behind MSW, including each
phone's UI socket (`WS /api/phones/:phoneId/ws`). With autoplay on, the phones, the Phonepilot Keyboard and the AI act by
themselves: press **Add phone**, and a few seconds later the "phone" scans the code, links, and ticks its setup steps;
**Attach Phonepilot Keyboard** finishes on the "phone" by itself; a task streams steps, screenshots and an answer. The second phone
scans as an iPhone, so attaching the same Keyboard to it shows "Phonepilot Keyboard on iPhone · Use it here" on the iQOO.

The **Simulator** button (bottom right) opens a panel to play any step by hand (scan as Android or iPhone, allow the
screen, finish Bluetooth, phone or Phonepilot Keyboard offline, a new Keyboard, the AI stopped on the Mac, sockets closed with 4005
or dropped, what gets plugged into USB: a brand-new Keyboard, your Keyboard offline, or one too old to answer; pull the
cable) and to start over from a scenario: `?sim=first-run` (default), `?sim=two-phones`, `?sim=working`.
**Set up over USB** (Attach Phonepilot Keyboard) talks to a simulated Keyboard on the dev server (`src/mocks/usb.ts`; any Wi-Fi
password of 8+ characters works except "wrongpassword"); in a real browser it uses Web Serial (`src/serial.ts`,
Chrome/Edge on a computer) and the flow in `src/usbSetup.ts`. Production builds contain no mock code.

## Rules

- **Shapes come from `@phonepilot/contracts`.** `src/api.ts` parses every response with its contract schema. The website
  uses `/api/phones*`, `/api/clickers` and runs by `phoneId` only.
- **Live, never by reload.** `src/live.ts` keeps one UI socket per phone (`src/ws.ts`): pushed statuses patch the phone
  list (`src/phones.ts` `applyStatus`, the cloud's own `summarize` mapping), run events stream into the conversation,
  4005 reconnects at once, 4004 stops. Mutations are optimistic.
- **UI words only:** AI, Phone, Phonepilot Keyboard, Task, Routine. Errors are plain sentences (`src/errors.ts`); `needs_clicker` is
  never an error but the composer's banner. `test/shell.test.tsx` checks every page for system words and IDs.
- **Design: Neo** (`design/system.md`, `design/tokens.json`). Colour roles are copied into `src/styles.css` as custom
  properties (`test/model.test.ts` keeps them in sync); fonts are Archivo (wide, 800), Atkinson Hyperlegible Next and
  JetBrains Mono from Fontsource; icons are Lucide plus our Phonepilot Keyboard glyph. Every animation has a reduced-motion variant.
- **Keys:** ⌘K switcher, ⌘N new task, ⌘↵ send, ⌘. stop, Esc closes the top sheet, the switcher or an overlaid panel.
- **Remote control** (`src/components/RemoteScreen.tsx`, rules in `src/control.ts`, frames in `src/liveFrames.ts`): the live
  screen takes clicks, holds, drags, the wheel and (once selected) your keyboard; Esc gives your keyboard back, Shift+Esc
  sends Esc to the phone. `/phones/:id/screen` is the large view. The simulator's panel can put a phone to sleep, lock
  it, break Wake or the unlock code, and make the Phonepilot Keyboard refuse fast taps.
- **Build output.** `vite build` writes `web/dist`, which is git-ignored; never commit it. When it is missing, the cloud
  package creates a placeholder so the Worker still has an assets directory.
