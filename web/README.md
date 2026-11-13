# @esp-auto/web

The operator UI: rigs, live status and the kill switch, runs and their timelines, approvals, recipes.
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
  socket (`msw/ws`), which sends `UiMessage`. The dev server plays a short scripted run after `POST /api/runs`: alarm and Do Not Disturb tasks stop for an approval and finish once you decide; anything else ends with an answer.
  Production builds contain no mock code.
- **Build output.** `vite build` overwrites the tracked placeholder `web/dist/index.html`. Don't commit the built
  file: `git checkout web/dist/index.html` restores the placeholder (Lead ruling, revisit in H4).
- **Kill switch.** Pinned to the bottom of every rig and run page. The first press lifts the cover; the stop button
  appears beside it, so a double click lands on "Close cover", never on Stop. The cover drops after 6 s or on Escape.
- **Approvals.** Approve is disabled for 1.5 s after a card appears and sends at most one decision per card. Deny and
  Approve sit far apart. A pending approval older than 10 minutes reads as expired with no buttons.
