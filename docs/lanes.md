# Wave 1 lane guide

Read this, then the spec (`docs/superpowers/specs/2026-11-11-phone-hid-agent-design.md`), then the plan's Global
Constraints, Review Focus, Parallel Execution Map and your lane's tasks
(`docs/superpowers/plans/2026-11-11-phone-hid-agent.md`). Hardware, accounts and phone details are in
`docs/setup-checklist.md`.

## State at the start of Wave 1

- Wave 0 is merged on `main`. Contracts are **frozen**: `contracts/**`, `cloud/wrangler.jsonc`, `cloud/src/index.ts`,
  `cloud/src/env.ts`, `pnpm-workspace.yaml`, root config and `tools/sim/**` belong to the Lead session.
- `pnpm -r test` and `pnpm -r typecheck` pass on `main`. Keep them passing.

## How lanes work

1. Work in your own git worktree on branch `lane/<x>`. Write only to the paths your lane owns (plan, "Ownership").
2. TDD per the plan: write the test, watch it fail, implement, watch it pass.
3. Merge each finished task to `main` as soon as its tests pass. There is no remote; `main` is checked out at
   `/Users/george/esp-auto` and nobody edits files there.
   ```
   git rebase main                      # in your worktree
   pnpm -r test                         # or your lane's own test command
   git -C /Users/george/esp-auto merge --ff-only lane/<x>
   ```
   If the fast-forward fails because `main` moved, rebase again and retry. Never force anything, never rewrite `main`.
4. Need a contract change? Don't edit frozen paths. Add a row to `docs/contract-changes.md` on your branch, merge it,
   and message the Lead session (the session that started you) with the request. Keep coding against the current
   contract until the Lead applies the change and tells every lane.
5. Stop at 👤 steps and ask the user. Prepare everything else first, then ask once.
6. Record spike results in `docs/spike-results.md` and integration notes in `docs/integration-log.md` (append only;
   a merge conflict there is resolved by keeping both sections).
7. Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Lead rulings every lane must know

- **Errors** (`contracts/src/errors.ts`): `sendCommand` resolves with a `DeviceAck` whenever the bridge answered;
  it rejects with a `HubError` only for `bridge_offline`, `paused`, `busy`, `timeout`. `getFrame` rejects with
  `phone_offline` for no phone socket, `frame_err not_broadcasting`, or no frame in 5000 ms + settleMs. Over Workers RPC
  only the message survives, so it is `"<code>: <detail>"`; read it with `hubErrorCode(e)`, never `instanceof`.
  Over HTTP, errors are `ApiError` JSON with `HUB_ERROR_STATUS[code]`; the router's `withJsonErrors` does this for
  anything a handler throws.
- **HTTP bodies** for every route are in `contracts/src/http.ts`, with fixtures in `contracts/fixtures/`.
  Use them; don't invent shapes.
- **Action bounds** match `DeviceCommand`. `Action.type` text (≤ 4000) is sent as consecutive device `type`
  commands of ≤ `TYPE_CHUNK_MAX` (512) characters.
- **Tests on Workers** use `@cloudflare/vitest-plugin` (`cloudflareTest()` in `cloud/vitest.config.ts`, `env` and
  `exports` from `cloudflare:workers`). The plan's mention of `@cloudflare/vitest-pool-workers` is outdated.
- **Containers locally**: `cloud/wrangler.jsonc` sets `dev.enable_containers: false`. Use
  `wrangler dev --enable-containers` when you need the agent image. The image builds with the **repo root** as
  context (`image_build_context: ".."`, `/.dockerignore`), so `agent/Dockerfile` COPY paths are repo-relative.
- **Docker Desktop is installed but not running.** Any real `wrangler deploy` that builds the agent image needs it.
  Ask the user before starting it; until then deploy with `--containers-rollout=none`.
- **Cloudflare account**: George Mathew (`a22fe9411b81705409eb7cdf9be367e3`), Workers Paid, `mathew.workers.dev`.
  `HUB_BASE_URL` = `https://esp-auto.mathew.workers.dev`. The D1 database and R2 bucket don't exist yet; lane C
  creates them at its first deploy and sends the D1 `database_id` to the Lead as a contract change.
  Secrets the user must supply (👤): `ANTHROPIC_API_KEY`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`. `INTERNAL_TOKEN` can be
  generated.
- **pnpm** enforces a one-day minimum release age; don't bypass it. A new dependency with install scripts needs an
  `allowBuilds` entry in `pnpm-workspace.yaml` (Lead-owned): request it as a contract change.
- **Simulators**: `tools/sim/bin/sim-bridge.mjs` and `sim-phone.mjs` run from any directory. The bridge acks after
  the gesture's real duration by default (`--no-realtime` to skip). Frames are synthetic iOS screens in
  `tools/sim/frames/ios-home`.
- **Wire details not spelled out in the contract**: the bridge always sends `err` with `ok:false` and never sends
  `err: null`. Phone apps also send the text `"ping"` every 20 s (the DO auto-replies `"pong"`). `KeyName` accepts
  any single printable ASCII character (uppercase means Shift + key) and named keys; `" "` and `"SPACE"` are the same
  key. Worker→device messages always carry every field, defaults included, but devices must still reject a missing
  required field with `bad_command`.

## Hardware and phones (details in `docs/setup-checklist.md`)

- **Both phones are the user's daily phones.** Install only our apps. Don't change settings, pair devices or start
  broadcasts without asking first (👤).
- iPhone 16 Pro, iOS 27.0.1, UDID `00008140-000839440AE8401C`, Developer Mode on, wired. Signing team ScaleXY
  `B2AA43A5CZ` (Development signing only, personal use). Bundle IDs: `com.scalexy.espauto.phonebridge`,
  `com.scalexy.espauto.phonebridge.broadcast`, App Group `group.com.scalexy.espauto.phonebridge`.
- iQOO 11 (I2212), Android 16 / OriginOS 6, adb serial `10BD1605RL0001K`, plugged straight into the Mac. OriginOS
  kills background apps aggressively and may ask on the phone to confirm USB installs (👤).
- ESP32-S3 N16R8 on the Raspberry Pi: `ssh pi`, port `/dev/serial/by-id/usb-1a86_USB_Single_Serial_5C82103943-if00`,
  `esptool` 5.6 in `~/.local/bin`. Build on the Mac with PlatformIO (`pio`), `scp` the image, flash on the Pi. The Pi
  is a dev host only, never part of the running system.
