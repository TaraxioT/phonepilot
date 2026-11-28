# Conventions

The rules that hold across the repo. They started as the Lead rulings of the Wave 1 lane process
(`docs/2026-11-11-lanes-wave1.md`, history) and were checked against the code on 2026-11-23. Architecture:
`docs/superpowers/specs/2026-11-11-phone-hid-agent-design.md` as amended by
`docs/decisions/2026-11-14-phones-first.md` and `docs/local-runner.md`. UI words: `docs/decisions/copy-glossary.md`.

## Errors (`contracts/src/errors.ts`)

- `sendCommand` resolves with a `DeviceAck` whenever the Phonepilot Keyboard answered (`ok:false` with an `AckError` is not a
  `HubError`). It rejects with a `HubError` only when there is no ack to return: `bridge_offline`, `paused`, `busy`
  (rate limit) or `timeout` (no ack within 5000 ms + the gesture's expected duration).
- `getFrame` rejects with `phone_offline` when there is no phone socket, the app answers `frame_err
  "not_broadcasting"`, or no frame arrives within 5000 ms + `settleMs`.
- `needs_clicker`: a task, routine or command for a phone without an attached Phonepilot Keyboard that serves it now.
  `runner_offline`: a task or repair could not start because no local runner is connected.
- Over Workers RPC only an Error's name and message survive, so the code is the message prefix:
  `"<code>: <detail>"`. Read it with `hubErrorCode(e)`, never `instanceof`.

## HTTP

- Errors are `ApiError` JSON `{ error: <code>, detail? }` with status `HUB_ERROR_STATUS[code]`. The router's
  `withJsonErrors` (`cloud/src/env.ts`) does this for anything a handler throws. `detail` is a sentence for people
  (copy glossary); `error` is the code.
- Every route's request and response bodies are in `contracts/src/http.ts`, with fixtures in `contracts/fixtures/`.
  Use them; don't invent shapes.

## Wire details not spelled out in the contract

- The Phonepilot Keyboard always sends `err` with `ok:false` and never sends `err: null`.
- Every socket client sends the bare text `"ping"`: Android every 10 s, the iPhone app and the Keyboard every 20 s, the
  local runner on its own heartbeat. The Durable Object answers `"pong"` through its WebSocket auto-response without
  waking. A phone or Keyboard socket that sends nothing, not even `"ping"`, for `IDLE_MS` (30 s) is closed; a runner
  socket after `RUNNER_STALE_MS` (90 s).
- `KeyName` accepts any single printable ASCII character (uppercase means Shift + key) and the named keys; `" "` and
  `"SPACE"` are the same key.
- `Action` bounds match `DeviceCommand`. `Action.type` text (≤ 4000) is sent as consecutive device `type` commands of
  ≤ `TYPE_CHUNK_MAX` (512) characters.
- Worker→device messages always carry every field, defaults included (`CmdEnvelope.parse` fills them), but devices
  must still reject a missing required field with `bad_command`.

## Contract changes

- `contracts/` (zod schemas and `contracts/fixtures/`) is the single source of truth for every wire format. Change it
  first, then the copies that must match it: Android (`apps/android/core`), iOS (`apps/ios/PhoneBridgeKit`) and the
  firmware. Their tests read the same `contracts/fixtures/`, so add or update a fixture for every new shape.
- Record each change as a row in `docs/contract-changes.md` (date, who, what changed, status).

## Tests on Workers

- `cloud/` tests use `@cloudflare/vitest-plugin`: `cloudflareTest()` in `cloud/vitest.config.ts`, with `env` and
  `exports` imported from `cloudflare:workers`. The plan's mention of `@cloudflare/vitest-pool-workers` is outdated.
- `pnpm -r test` and `pnpm -r typecheck` pass on `main`. Keep them passing.

## Simulators

- `tools/sim/bin/sim-bridge.mjs` (a fake Phonepilot Keyboard) and `sim-phone.mjs` run from any directory. The bridge acks after the
  gesture's real duration by default (`--no-realtime` to skip). Frames are synthetic iOS screens in
  `tools/sim/frames/ios-home`.

## Commits

- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
