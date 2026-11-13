# @esp-auto/web

The operator UI: rigs, live status and the kill switch, runs and their timelines, recipes. There are no approvals: tasks run straight through.
React 19 + Vite + React Router + TanStack Query. Served by the Worker's `ASSETS` binding from `web/dist`, behind Cloudflare Access.

```bash
pnpm --filter @esp-auto/web dev        # http://localhost:5178 with MSW mocks (VITE_MOCKS=0 to turn them off)
pnpm --filter @esp-auto/web test       # vitest + Testing Library, against the same MSW handlers
pnpm --filter @esp-auto/web e2e        # Playwright smoke test, desktop and 375 px phone width
pnpm --filter @esp-auto/web build      # writes web/dist
```

## Rules

- **Shapes come from `@esp-auto/contracts`.** `src/api.ts` parses every response with its contract schema; a mismatch
  surfaces as `bad_response`. Failed calls show the `ApiError` code (`ErrorNote`).
- **Mocks** (`src/mocks/`) are seeded from `contracts/fixtures` and parse every record. They cover HTTP and the UI
  socket (`msw/ws`), which sends `UiMessage`. The dev server plays a short scripted run after `POST /api/runs`: alarm and Do Not Disturb tasks tap Confirm and finish; anything else ends with an answer.
  Production builds contain no mock code.
- **Build output.** `vite build` overwrites the tracked placeholder `web/dist/index.html`. Don't commit the built
  file: `git checkout web/dist/index.html` restores the placeholder (Lead ruling, revisit in H4).
- **Design.** The "Console" system in `design/system.md`: tokens as CSS custom properties in `src/styles.css` (dark
  first, light via `prefers-color-scheme` or `data-theme`), and the shared components `Lamp`, `StatusRow`, `Card`,
  `PrimaryButton`, `SecondaryButton`, `GuardedButton`, `Checklist`, `QrPanel` in `src/components/`.
- **Kill switch.** A `GuardedButton`, pinned to the bottom of every rig and run page. The first press lifts the cover;
  the stop button appears beside it and "Cancel" takes the cover's place, so a double click lands on Cancel, never on
  Stop. The cover drops after 6 s or on Escape.
- **Add phone** is one click: `POST /api/rigs {}` and a QR of `pairingLink` for the phone's camera; the lamp turns ok
  when the phone connects. Board and phone tokens hide behind a disclosure for manual setups, shown once.
- **`/pair`** is public (outside Access) and renders without any `/api` call. It reads `#r=…&t=…` and offers the
  `phonebridge://pair?…` fallback. `public/.well-known/` holds the App Link (`assetlinks.json`, debug key) and
  Universal Link (`apple-app-site-association`) files; the Worker serves them as JSON.
- **No approvals.** The UI never calls `/api/approvals`. Old runs that carry approval events show them as plain
  steps, without buttons; `/approvals` redirects to the task page.
