# Integration log

Superseded 2026-11-14: the agent runs as a local runner on the Mac (docs/local-runner.md), not in a Cloudflare
Container. The agent-container setup, region pinning and `ANTHROPIC_API_KEY` notes below are history.

## X3 — Agent through simulators against the deployed Worker (C + A + R) — PASS, 2026-11-14

**Setup.** Deployed Worker `https://esp-auto.mathew.workers.dev` with remote D1, R2, Workflows and the agent container
(final run on Worker version `891e1ad8`, agent image `sha256:24a3e687…`). `sim-bridge` (abs_mouse) and `sim-phone`
(`tools/sim/frames/ios-home`, which serves its 5 frames in a fixed cycle, one per frame request) run on a Mac and connect
over `/ws/*`. Each test seeds a throwaway iOS rig straight into D1 with token hashes it generates, and deletes the rig,
its runs, events, approvals, schedules and recipes afterwards (verified: 0 rows left; R2 frames under
`frames/<rigId>/` expire with the bucket lifecycle). Run with:

```
E2E_ORIGIN=https://esp-auto.mathew.workers.dev pnpm --filter @esp-auto/agent test:e2e   # step 1
E2E_ORIGIN=https://esp-auto.mathew.workers.dev pnpm --filter @esp-auto/agent test:x3    # steps 2 and 3
```

Secrets come from `agent/.env.e2e` (gitignored): `ANTHROPIC_API_KEY`, `ANTHROPIC_WORKSPACE_ID`, `INTERNAL_TOKEN`.
`INTERNAL_TOKEN` was rotated for X3 with the user's OK (lane C's value was never stored); the current value is in the
main checkout's `.env`.

| Step | Result |
|---|---|
| 1. A5 agent E2E ("Open Settings"), runner in-process against the deployed `/internal` API | ✅ 22 s, outcome `succeeded`, D1 run `succeeded` |
| 2. Recipe replay through `RecipeRunWorkflow`, started by its webhook (`/hooks/recipes/:id/run`) | ✅ 16 s, 4/4 steps ok (`open_app`, `expect "General"`, `tap_text "General"`, `expect "About"`). No agent or repair run, no `agent_text`, and no agent container instance for the rig before or after: **zero LLM calls** |
| 3. Induced failure: v1 expects "About This iPhone", which the frames don't have (they say "About") | ✅ replay failed at step 4 `expect_timeout` → repair run started in the agent container (`iad09`) → `succeeded` in 99 s total → **draft v2 saved by the agent**; v1 stays active |

Draft v2 from the repair agent: `open_app Settings` → `expect General` → `tap_text General` → `expect Software Update` →
`tap_text About` → `expect iOS Version`. The agent said it could not verify v2 end to end because the screen "keeps
jumping to other apps" — that is the sim's fixed frame cycle, not a bug.

**Findings.**
- **Agent containers must be pinned to API-supported regions.** Without constraints the container started in
  **`hkg08` (Hong Kong)**, and every repair run failed in under a second with the API's *"Request blocked before it
  reached Anthropic's API (HTTP 403) · the network this request came from isn't allowed"*. Spike S2's container
  happened to land in SIN, so S2 never saw this. Fixed by the Lead in 8baf739: `constraints.regions = ["ENAM", "WNAM",
  "WEUR"]`. The first repair run after that deploy still started in `hkg08`; after the next deploy the container
  started in `iad09` and passed. Locations come from the GraphQL `containersMetricsAdaptiveGroups.location` dimension
  (`wrangler containers instances` shows `location: null` once an instance stops).
- The agent now appends its placement to a failed run's summary when the API refuses the network:
  `[container <location region country>, egress colo=… loc=…]` (43998b5).
- `tap_text` reads exactly one frame, so a recipe needs an `expect` checkpoint before tapping something that has to
  appear first. The first replay without one failed at `tap_text "General"`, and since `text_not_found` is repairable,
  it started a repair run. Recipes the agent writes already use checkpoints (the repair prompt asks for them).
- A deploy whose image push takes about a minute failed once at the container-application step with `Unauthorized`
  (OAuth token); the retry, with the image already pushed, succeeded.

**Cost.** A few cents of API usage across the step 1 run and three repair runs (two were refused by the API before any
tokens were used).
