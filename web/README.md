# @esp-auto/web

esp-auto for your computer: an app-like messaging window. Your phones down the side, one conversation per phone (your
tasks are your messages, the AI's steps and screenshots stream in), the composer at the bottom, the phone's live screen
and its Clicker on the right. React 19 + Vite + React Router + TanStack Query, served by the Worker's `ASSETS` binding
from `web/dist`, behind Cloudflare Access (`/pair` is public).

```bash
pnpm --filter ./web dev        # http://localhost:5178 with the onboarding simulator (VITE_MOCKS=0 to turn mocks off)
pnpm --filter ./web test       # vitest + Testing Library, against the same mock backend
pnpm --filter ./web e2e        # Playwright: the onboarding story at desktop width, the compact layout at 375 px
pnpm --filter ./web build      # writes web/dist; then `git checkout web/dist/index.html`
```

## The simulator (dev server only)

The dev server runs an in-memory backend (`src/mocks/`: `db.ts`, `handlers.ts`, `sim.ts`) behind MSW, including each
phone's UI socket (`WS /api/phones/:phoneId/ws`). With autoplay on, the phones, the Clicker and the AI act by
themselves: press **Add phone**, and a few seconds later the "phone" scans the code, links, and ticks its setup steps;
**Attach Clicker** finishes on the "phone" by itself; a task streams steps, screenshots and an answer. The second phone
scans as an iPhone, so attaching the same Clicker to it shows "Clicker on iPhone · Use it here" on the iQOO.

The **Simulator** button (bottom right) opens a panel to play any step by hand (scan as Android or iPhone, allow the
screen, finish Bluetooth, phone or Clicker offline, a new Clicker, the AI stopped on the Mac, sockets closed with 4005
or dropped) and to start over from a scenario: `?sim=first-run` (default), `?sim=two-phones`, `?sim=working`.
Production builds contain no mock code.

## Rules

- **Shapes come from `@esp-auto/contracts`.** `src/api.ts` parses every response with its contract schema. The website
  uses `/api/phones*`, `/api/clickers` and runs by `phoneId` only.
- **Live, never by reload.** `src/live.ts` keeps one UI socket per phone (`src/ws.ts`): pushed statuses patch the phone
  list (`src/phones.ts` `applyStatus`, the cloud's own `summarize` mapping), run events stream into the conversation,
  4005 reconnects at once, 4004 stops. Mutations are optimistic.
- **UI words only:** AI, Phone, Clicker, Task, Routine. Errors are plain sentences (`src/errors.ts`); `needs_clicker` is
  never an error but the composer's banner. `test/shell.test.tsx` checks every page for system words and IDs.
- **Design: Neo** (`design/system.md`, `design/tokens.json`). Colour roles are copied into `src/styles.css` as custom
  properties (`test/model.test.ts` keeps them in sync); fonts are Archivo (wide, 800), Atkinson Hyperlegible Next and
  JetBrains Mono from Fontsource; icons are Lucide plus our Clicker glyph. Every animation has a reduced-motion variant.
- **Keys:** ⌘K switcher, ⌘N new task, ⌘↵ send, ⌘. stop, Esc closes the top sheet, the switcher or an overlaid panel.
- **Build output.** `vite build` overwrites the tracked placeholder `web/dist/index.html`; restore it with
  `git checkout web/dist/index.html` and never commit the built file.
