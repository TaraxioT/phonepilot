# Phone HID Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. This plan is organized in **lanes** that run in parallel. Read "Parallel Execution Map" and your lane's brief before starting.

**Goal:** An ESP32-S3 Bluetooth HID bridge, phone companion apps and a Cloudflare-hosted Claude Agent SDK service that together run, record, replay and repair automations on a real iPhone and Android phone.

**Architecture:** The bridge connects outbound over WSS to a per-rig `DeviceHub` Durable Object and turns JSON commands into BLE HID reports. The phone app connects to the same DO and answers on-demand frame requests (JPEG plus OCR). An `AgentContainer` (Cloudflare Containers) runs `@anthropic-ai/claude-agent-sdk` with in-process MCP phone tools that call the Worker's internal API. Saved recipes replay in a `RecipeRunWorkflow` without LLM calls and start a repair agent run when a checkpoint fails.

**Tech Stack:** ESP32-S3 / PlatformIO (Arduino core 3.x) / NimBLE-Arduino 2.x / ArduinoJson 7 / arduinoWebSockets · TypeScript 5, pnpm workspaces, zod, vitest · Cloudflare Workers, Durable Objects (SQLite), Containers, Workflows, D1, R2, Access, Cron Triggers · `@anthropic-ai/claude-agent-sdk`, model `claude-opus-5-5` · Swift 6 / SwiftUI / ReplayKit / Vision / XcodeGen · Kotlin / MediaProjection / ML Kit Text Recognition / OkHttp · React 19 + Vite + TanStack Query + MSW.

**Spec:** `docs/superpowers/specs/2026-11-11-phone-hid-agent-design.md` (decisions D1–D9, assumptions A1–A4).

## Global Constraints

- Agent model: `claude-opus-5-5` everywhere. No other model in v1.
- Cloudflare account on the Workers **Paid** plan (Containers require it). Worker `compatibility_flags: ["nodejs_compat"]`.
- The agent container runs as a **non-root** user (`USER node`). Built-in Agent SDK tools are disabled (`tools: []`); only `mcp__phone__*` and `Skill` are allowed.
- Coordinates on the wire (device commands, actions, recipes) are **normalized floats in [0,1]**, portrait screen space, origin top-left. Agent tools take **pixel coordinates of the last `screen` image** and convert.
- HID absolute logical range: `0..32767` on both axes.
- Device command ids are ULIDs. The DeviceHub sends **one command at a time per rig** and waits for its ack. Ack timeout = `5000 ms + expected duration` (swipe `durationMs`, long press `holdMs`, type `text.length × charDelayMs`).
- The bridge **keeps the last 32 command ids** and re-acks a duplicate without executing it.
- The bridge sends `release_all` to the HID stack on: WSS disconnect, BLE reconnect, boot, and the `release_all` command.
- Frames: JPEG longest side ≤ `maxSide` (default 1024), payload ≤ **512 KiB JPEG** (stays under the Workers 1 MiB WebSocket message limit after base64). The phone app waits `settleMs` (default 300) after a request, then encodes the **most recent** buffer.
- HID typing is US-ASCII `0x20–0x7E` plus `\n`. Android non-ASCII goes through `clipboard_set` then Ctrl+V. iOS non-ASCII returns `non_ascii_text` in v1.
- BLE device name `PhoneBridge-XXXX-<M>` where `XXXX` = last 4 hex digits of the MAC and `<M>` = `T` (touch), `A` (abs_mouse), `R` (rel_mouse).
- Approval keywords (case-insensitive, whole word): `send, pay, buy, purchase, order, checkout, confirm, delete, remove, transfer, post, publish, submit, call, subscribe, accept, allow`. Proximity: the OCR box contains the tap point, or its center is within `0.08` normalized distance. Pending approvals expire after **10 minutes** = denied.
- Secrets are never in source. Firmware secrets live in NVS via the captive portal. Worker secrets: `ANTHROPIC_API_KEY`, `INTERNAL_TOKEN`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`. Rig and webhook tokens are stored as SHA-256 hashes in D1 and shown once.
- Portrait only in v1. Any frame with `w > h` makes pointer actions fail with `landscape_unsupported`.

## Review Focus

1. **Link drops mid-gesture** (Wi-Fi or BLE lost while a finger or button is down). Expect: no stuck touch; the bridge sends a release report. Test owner: F3 `test_disconnect_releases_all`.
2. **Agent acts on a stale screen** (frame captured before the last action settled). Expect: frames are requested only after the ack, and the app encodes a buffer that arrived in the settle window. Test owners: C3 `frame request is sent only after previous ack`, I2 `testReturnsBufferArrivingDuringSettle`, D2 `returnsImageArrivingDuringSettle`.
3. **Phone app gone** (broadcast stopped, phone locked, app killed). Expect: tools return `phone_offline` and the agent stops instead of guessing. Test owners: C3 `getFrame rejects with phone_offline`, R1 `maps phone_offline`.
4. **Duplicate or retried commands and approvals** (network retry, double-click Approve). Expect: no double tap and no double approval. Test owners: F3 `test_duplicate_id_reacked_not_executed`, C4 `deciding an approval twice is a no-op`.
5. **Non-ASCII or overlong text** passed to `type`. Expect: an explicit error, or the clipboard path on Android; never silently dropped characters. Test owners: R1 `non-ASCII text on iOS returns non_ascii_text`, F1 `test_keymap_rejects_non_ascii`.

---

## Parallel Execution Map

### Waves

```
WAVE 0  Foundation (Lead, sequential)   T0.1 → T0.2 → T0.3 → T0.4
        ── merge to main; contracts and router FROZEN ──
WAVE 1  7 lanes in parallel (each in its own worktree/branch)
  F  Firmware        S1,S4 → F1 → F2 → F3 → F4 → F5
  C  Cloud core      C1 → C2 → C3 → C4 → C5
  R  Actions+Recipes R1 → R2 → R3            (R3 needs A3 merged)
  A  Agent           S2+A1 → A2 → A3 → A4 → A5   (A2 needs R1 merged)
  I  iOS app         S3 → I1 → I2 → I3 [→ I4 only if S1 fails]
  D  Android app     S5 → D1 → D2 → D3
  W  Web UI          W1 → W2 → W3 → W4      (against MSW mocks)
WAVE 2  Integration   X1 (F+C, hardware) ║ X2 (I/D+C, hardware) ║ X3 (C+A+R, simulators)
                      → X4 (everything, real phones) → X5 (record/replay/repair)
WAVE 3  Hardening     H1 ║ H2 ║ H3 ║ H4
```

**Critical path:** T0.2 → C2 → C3 → R1 → A2 → A3 → X3 → X4 → X5. Staff lanes C, R and A first if concurrency is limited.

**Minimum useful concurrency:** 4 lanes (F, C+R, A, I or D). **Maximum:** 7 lanes.

### Ownership (no two lanes write the same path)

| Lane | Owns (write) | Reads |
|---|---|---|
| Lead | `contracts/**`, `cloud/wrangler.jsonc`, `cloud/src/index.ts`, `pnpm-workspace.yaml`, root config, `tools/sim/**` | everything |
| F | `firmware/**`, `spikes/s1-*`, `spikes/s4-*` | `contracts/` |
| C | `cloud/src/hub/**`, `cloud/src/routes/**`, `cloud/src/auth.ts`, `cloud/src/db.ts`, `cloud/migrations/0001_*.sql`, `cloud/test/hub/**`, `cloud/test/routes/**` | `contracts/` |
| R | `packages/core/**`, `cloud/src/recipes/**`, `cloud/migrations/0002_*.sql`, `cloud/test/recipes/**` | `contracts/`, `cloud/src/hub` (RPC types only) |
| A | `agent/**`, `cloud/src/agent/**`, `cloud/test/agent/**`, `spikes/s2-*` | `contracts/`, `packages/core` |
| I | `apps/ios/**`, `spikes/s3-*` | `contracts/fixtures` |
| D | `apps/android/**`, `spikes/s5-*` | `contracts/fixtures` |
| W | `web/**` | `contracts/` |

**Rules**
1. Contracts are frozen after Wave 0. A lane that needs a change opens a "contract change" note in `docs/contract-changes.md`, and the Lead applies it and tells every lane. Never edit `contracts/` from a lane branch.
2. Lanes merge each task to `main` as soon as its tests pass (trunk-based), so dependents can pick it up.
3. Lanes code against **interfaces plus fakes**. Nothing in Wave 1 waits on hardware except spikes and tasks marked 👤.
4. 👤 = needs the user (flashing, phone settings, Apple signing, Cloudflare login). Prepare everything else first, then ask once.

---

## Repository Layout

```
esp-auto/
  package.json, pnpm-workspace.yaml, tsconfig.base.json, .gitignore, .editorconfig
  contracts/         @esp-auto/contracts  zod schemas + TS types + JSON fixtures
  packages/core/     @esp-auto/core       performAction(), findText(), approvalGate()
  cloud/             @esp-auto/cloud      Worker, DeviceHub DO, routes, recipes, AgentContainer class
  agent/             @esp-auto/agent      container image: Agent SDK server + MCP phone tools
  web/               @esp-auto/web        React UI, built into cloud's static assets
  tools/sim/         @esp-auto/sim        fake-bridge, fake-phone CLIs
  firmware/          PlatformIO project
  apps/ios/          XcodeGen project + PhoneBridgeKit Swift package
  apps/android/      Gradle project (:app, :core)
  spikes/            throwaway spike code, one folder per spike
  docs/              spec, plan, contract-changes.md, runbook
```

---

## WAVE 0 — Foundation (Lead lane)

### Task 0.1: Repository scaffold

**Files:**
- Create: `package.json` (private, scripts `test`, `typecheck`, `lint`), `pnpm-workspace.yaml` (`contracts`, `packages/*`, `cloud`, `agent`, `web`, `tools/*`), `tsconfig.base.json` (strict, ES2022, moduleResolution bundler), `.gitignore` (node_modules, dist, .wrangler, .pio, build, DerivedData, *.xcodeproj, .dev.vars, local.properties), `.editorconfig`, `docs/contract-changes.md` (empty log)

- [ ] **Step 1:** `git init -b main` in `/Users/george/esp-auto`, add the files above
- [ ] **Step 2:** Run `pnpm install && pnpm -r typecheck`. Expected: exits 0 (no packages yet)
- [ ] **Step 3:** Commit `chore: scaffold monorepo`

### Task 0.2: Contracts package

**Files:**
- Create: `contracts/package.json` (`@esp-auto/contracts`, dep `zod`, devDep `vitest`), `contracts/src/{device.ts,phone.ts,action.ts,recipe.ts,api.ts,platformKeys.ts,index.ts}`
- Create: `contracts/fixtures/*.json` (one valid example per message type, plus `invalid/*.json`)
- Test: `contracts/test/schemas.test.ts`

**Interfaces — Produces (exact, every lane depends on these):**

```ts
// device.ts — Worker ⇄ bridge, JSON text frames over WSS
export const Norm = z.number().min(0).max(1);
export const PointerMode = z.enum(["touch", "abs_mouse", "rel_mouse"]);
export const Mod = z.enum(["CTRL", "SHIFT", "ALT", "GUI"]);
export const NamedKey = z.enum(["ENTER","TAB","ESC","BACKSPACE","DELETE","SPACE","UP","DOWN","LEFT","RIGHT","HOME","END","PAGE_UP","PAGE_DOWN"]);
export const KeyName = z.union([NamedKey, z.string().regex(/^[\x20-\x7E]$/)]);
export const ConsumerUsage = z.enum(["HOME","BACK","SEARCH","VOL_UP","VOL_DOWN","MUTE","PLAY_PAUSE","NEXT","PREV","EJECT"]);
// firmware usage ids: HOME 0x0223 BACK 0x0224 SEARCH 0x0221 VOL_UP 0x00E9 VOL_DOWN 0x00EA
//                     MUTE 0x00E2 PLAY_PAUSE 0x00CD NEXT 0x00B5 PREV 0x00B6 EJECT 0x00B8
export const DeviceCommand = z.discriminatedUnion("op", [
  z.object({ op: z.literal("tap"), x: Norm, y: Norm, holdMs: z.number().int().min(20).max(2000).default(60) }),
  z.object({ op: z.literal("long_press"), x: Norm, y: Norm, holdMs: z.number().int().min(300).max(5000).default(800) }),
  z.object({ op: z.literal("swipe"), x1: Norm, y1: Norm, x2: Norm, y2: Norm,
             durationMs: z.number().int().min(50).max(3000).default(300), steps: z.number().int().min(2).max(100).default(20) }),
  z.object({ op: z.literal("type"), text: z.string().min(1).max(512).regex(/^[\x20-\x7E\n]+$/),
             charDelayMs: z.number().int().min(5).max(200).default(25) }),
  z.object({ op: z.literal("key"), key: KeyName, mods: z.array(Mod).max(4).default([]) }),
  z.object({ op: z.literal("consumer"), usage: ConsumerUsage }),
  z.object({ op: z.literal("release_all") }),
  z.object({ op: z.literal("set_mode"), mode: PointerMode }),
  z.object({ op: z.literal("set_rel_calibration"), countsPerUnitX: z.number().positive(), countsPerUnitY: z.number().positive() }),
  z.object({ op: z.literal("ota"), url: z.string().url().startsWith("https://"), sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.object({ op: z.literal("status") }),
]);
export const CmdEnvelope = z.object({ t: z.literal("cmd"), id: z.string().length(26), cmd: DeviceCommand });
export const AckError = z.enum(["busy","bad_command","ble_disconnected","unsupported_in_mode","paused","timeout","internal"]);
export const DeviceAck = z.object({ t: z.literal("ack"), id: z.string(), ok: z.boolean(), err: AckError.optional(), durMs: z.number().int().nonnegative() });
export const BridgeHello = z.object({ t: z.literal("hello"), role: z.literal("bridge"), fw: z.string(), rigId: z.string(),
  mac: z.string(), mode: PointerMode, bleConnected: z.boolean(), freeHeap: z.number().int() });
export const BridgeEvent = z.object({ t: z.literal("evt"), kind: z.enum(["ble_connected","ble_disconnected","mode_changed","ota_progress","error"]), detail: z.string().optional() });
// Keepalive: bridge sends the text "ping" every 20 s; the DO auto-responds "pong" (setWebSocketAutoResponse).

// phone.ts — Worker ⇄ phone app
export const Platform = z.enum(["ios", "android"]);
export const OcrBox = z.object({ text: z.string(), x: Norm, y: Norm, w: Norm, h: Norm, conf: z.number().min(0).max(1) });
export const A11yNode = z.object({ id: z.string(), text: z.string().optional(), desc: z.string().optional(), cls: z.string(),
  clickable: z.boolean(), editable: z.boolean(), x: Norm, y: Norm, w: Norm, h: Norm });
export const PhoneHello = z.object({ t: z.literal("hello"), role: z.literal("phone"), platform: Platform, appVer: z.string(), osVer: z.string(),
  screen: z.object({ w: z.number().int(), h: z.number().int() }), caps: z.object({ ocr: z.boolean(), a11y: z.boolean(), findPointer: z.boolean(), clipboard: z.boolean() }) });
export const FrameOptions = z.object({ maxSide: z.number().int().min(256).max(1600).default(1024), quality: z.number().min(0.3).max(0.95).default(0.7),
  ocr: z.boolean().default(true), a11y: z.boolean().default(false), settleMs: z.number().int().min(0).max(3000).default(300),
  findPointer: z.object({ rgb: z.tuple([z.number().int(), z.number().int(), z.number().int()]), tolerance: z.number().int().max(128) }).optional() });
export const FrameRequest = FrameOptions.extend({ t: z.literal("frame_req"), id: z.string() });
export const FrameResponse = z.object({ t: z.literal("frame"), id: z.string(), ts: z.number().int(), w: z.number().int(), h: z.number().int(),
  jpegB64: z.string(), ocr: z.array(OcrBox), a11y: z.array(A11yNode).optional(), pointer: z.object({ x: Norm, y: Norm }).nullable().optional() });
export const FrameError = z.object({ t: z.literal("frame_err"), id: z.string(), err: z.enum(["not_broadcasting","too_large","internal"]) });
export const ClipboardSet = z.object({ t: z.literal("clipboard_set"), id: z.string(), text: z.string().max(4000) }); // android only
export const PhoneAck = z.object({ t: z.literal("ack"), id: z.string(), ok: z.boolean() });
export type Frame = Omit<z.infer<typeof FrameResponse>, "t" | "id" | "jpegB64"> & { frameKey: string; jpeg: Uint8Array };

// action.ts — the shared verb set for agent tools AND recipe steps (normalized coords)
export const SystemAction = z.enum(["home","back","app_switcher","search","keyboard_toggle","volume_up","volume_down"]);
export const Action = z.discriminatedUnion("op", [
  z.object({ op: z.literal("tap"), x: Norm, y: Norm }),
  z.object({ op: z.literal("tap_text"), text: z.string().min(1), occurrence: z.number().int().min(1).default(1), approve: z.boolean().default(false) }),
  z.object({ op: z.literal("long_press"), x: Norm, y: Norm, holdMs: z.number().int().default(800) }),
  z.object({ op: z.literal("swipe"), x1: Norm, y1: Norm, x2: Norm, y2: Norm, durationMs: z.number().int().default(300) }),
  z.object({ op: z.literal("type"), text: z.string().min(1).max(4000) }),          // may contain {{param}}
  z.object({ op: z.literal("key"), key: KeyName, mods: z.array(Mod).default([]) }),
  z.object({ op: z.literal("system"), action: SystemAction }),
  z.object({ op: z.literal("run_shortcut"), name: z.string().min(1) }),           // ios only
  z.object({ op: z.literal("open_app"), name: z.string().min(1) }),
  z.object({ op: z.literal("expect"), text: z.string().min(1), timeoutMs: z.number().int().max(60000).default(8000), absent: z.boolean().default(false) }),
  z.object({ op: z.literal("wait"), ms: z.number().int().min(0).max(30000) }),
]);
export const ActionError = z.enum(["text_not_found","expect_timeout","bridge_error","phone_offline","bridge_offline","landscape_unsupported",
  "unsupported_on_platform","non_ascii_text","paused","approval_required","approval_denied"]);

// recipe.ts
export const Recipe = z.object({ id: z.string(), name: z.string().min(1).max(80), platform: Platform, version: z.number().int().min(1),
  params: z.record(z.string().regex(/^[a-z][a-z0-9_]*$/), z.object({ description: z.string().optional() })).default({}),
  steps: z.array(Action).min(1).max(200) });
export const RecipeDraft = Recipe.omit({ id: true, version: true });

// api.ts — HTTP shapes (public /api/*, internal /internal/*) and the run event stream
export const RunKind = z.enum(["agent","recipe","repair"]);
export const RunStatus = z.enum(["queued","running","waiting_approval","succeeded","failed","cancelled"]);
export const RunEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("status"), status: RunStatus }),
  z.object({ type: z.literal("agent_text"), text: z.string() }),
  z.object({ type: z.literal("action"), action: Action, ok: z.boolean(), error: ActionError.optional(), detail: z.string().optional() }),
  z.object({ type: z.literal("command"), cmd: DeviceCommand, ack: DeviceAck }),
  z.object({ type: z.literal("frame"), frameKey: z.string(), w: z.number().int(), h: z.number().int() }),
  z.object({ type: z.literal("approval"), approvalId: z.string(), status: z.enum(["pending","approved","denied","expired"]), summary: z.string() }),
  z.object({ type: z.literal("recipe_step"), index: z.number().int(), ok: z.boolean(), error: ActionError.optional() }),
  z.object({ type: z.literal("done"), outcome: z.enum(["succeeded","failed","cancelled"]), summary: z.string() }),
]);
export const StoredRunEvent = z.object({ runId: z.string(), seq: z.number().int(), ts: z.number().int(), event: RunEvent });
export const RigStatus = z.object({ rigId: z.string(), paused: z.boolean(), activeRunId: z.string().nullable(),
  bridge: z.object({ online: z.boolean(), fw: z.string().optional(), mode: PointerMode.optional(), bleConnected: z.boolean(), lastSeen: z.number().int().nullable() }),
  phone: z.object({ online: z.boolean(), platform: Platform.optional(), screen: z.object({ w: z.number(), h: z.number() }).optional(), appVer: z.string().optional(), lastSeen: z.number().int().nullable() }) });
export const CommandInput = z.object({ cmd: DeviceCommand, runId: z.string().optional() });
export const StartAgentRun = z.object({ runId: z.string(), rigId: z.string(), kind: z.enum(["agent","repair"]), prompt: z.string().min(1),
  platform: Platform, repair: z.object({ recipeId: z.string(), version: z.number().int(), failedIndex: z.number().int(), error: ActionError }).optional() });
export interface HubClient {                       // implemented by DO RPC (cloud) and by HTTP (agent)
  sendCommand(input: z.infer<typeof CommandInput>): Promise<z.infer<typeof DeviceAck>>;
  getFrame(opts: Partial<z.infer<typeof FrameOptions>> & { runId?: string }): Promise<Frame>;
  setClipboard(text: string): Promise<void>;       // throws unsupported_on_platform on ios
}
// Route table (paths are contract; handlers belong to lanes):
//  WS   /ws/bridge?rig=ID   (Bearer bridgeToken)          → DeviceHub tag "bridge"
//  WS   /ws/phone?rig=ID    (Bearer phoneToken)           → DeviceHub tag "phone"
//  WS   /api/rigs/:rigId/ws (Access)                      → DeviceHub tag "ui"  (pushes RigStatus + StoredRunEvent)
//  GET  /api/rigs · POST /api/rigs {name,platform} → {rigId,bridgeToken,phoneToken,phonePairingUri}
//  POST /api/rigs/:rigId/{snapshot|command|stop|resume}
//  POST /api/runs {rigId,prompt} → {runId} · GET /api/runs?rigId= · GET /api/runs/:runId → {run, events: StoredRunEvent[]}
//  GET  /api/frames/:frameKey → image/jpeg
//  GET  /api/approvals?status=pending · POST /api/approvals/:id {decision:"approved"|"denied"}
//  GET/POST /api/recipes · GET/PUT /api/recipes/:id · POST /api/recipes/:id/versions/:v/promote
//  POST /api/recipes/:id/run {rigId,params} · PUT /api/recipes/:id/schedule {cron|null,rigId,params} · POST /api/recipes/:id/webhook-token
//  POST /hooks/recipes/:id/run (Bearer webhookToken) {rigId?,params}
//  POST /internal/rigs/:rigId/commands CommandInput → DeviceAck
//  POST /internal/rigs/:rigId/frame FrameOptions&{runId?} → {frame without jpeg, jpegB64}
//  POST /internal/rigs/:rigId/clipboard {text} · GET /internal/rigs/:rigId/status
//  POST /internal/approvals {runId,rigId,summary,frameKey} → {approvalId}
//  GET  /internal/approvals/:id?waitMs=25000 → {status}
//  POST /internal/runs/:runId/events RunEvent → 204
//  POST /internal/recipes {runId, draft: RecipeDraft, recipeId?} → {recipeId, version}
// Phone pairing URI: phonebridge://pair?u=<urlencoded worker origin>&r=<rigId>&t=<phoneToken>

// platformKeys.ts — CANDIDATE mappings, confirmed by spikes S1 (ios) and S5 (android)
export const SYSTEM_KEYS: Record<"ios"|"android", Partial<Record<z.infer<typeof SystemAction>, z.infer<typeof DeviceCommand>[]>>> = {
  ios: { home: [{ op: "key", key: "h", mods: ["GUI"] }], search: [{ op: "key", key: " ", mods: ["GUI"] }],
         app_switcher: [{ op: "key", key: "TAB", mods: ["GUI"] }], keyboard_toggle: [{ op: "consumer", usage: "EJECT" }],
         volume_up: [{ op: "consumer", usage: "VOL_UP" }], volume_down: [{ op: "consumer", usage: "VOL_DOWN" }] },
  android: { home: [{ op: "consumer", usage: "HOME" }], back: [{ op: "consumer", usage: "BACK" }],
         app_switcher: [{ op: "key", key: "TAB", mods: ["ALT"] }], search: [{ op: "consumer", usage: "SEARCH" }],
         volume_up: [{ op: "consumer", usage: "VOL_UP" }], volume_down: [{ op: "consumer", usage: "VOL_DOWN" }] },
};
```

- [ ] **Step 1: Write the failing tests** in `contracts/test/schemas.test.ts`

```ts
test("every fixture parses with its schema", ...)            // fixtures/<Schema>.*.json → Schema.parse succeeds
test("every invalid fixture is rejected", ...)               // fixtures/invalid/<Schema>.*.json → safeParse().success === false
test("type rejects non-ASCII", () => expect(DeviceCommand.safeParse({op:"type",text:"héllo"}).success).toBe(false));
test("tap defaults holdMs to 60", () => expect(DeviceCommand.parse({op:"tap",x:.5,y:.5})).toMatchObject({holdMs:60}));
test("coordinates outside [0,1] rejected", () => expect(Action.safeParse({op:"tap",x:1.2,y:0}).success).toBe(false));
test("recipe needs at least one step", () => expect(RecipeDraft.safeParse({name:"x",platform:"ios",steps:[]}).success).toBe(false));
```

- [ ] **Step 2:** Run `pnpm --filter @esp-auto/contracts test`. Expected: FAIL (modules missing)
- [ ] **Step 3:** Implement the schemas exactly as above. Export the inferred types (`export type DeviceCommand = z.infer<typeof DeviceCommand>` and so on) from `index.ts`. Write the fixtures; Swift/Kotlin lanes use them as golden test vectors
- [ ] **Step 4:** Run the tests. Expected: PASS
- [ ] **Step 5:** Commit `feat(contracts): wire protocol, actions, recipes, api shapes`

### Task 0.3: Cloud skeleton with every binding

**Files:**
- Create: `cloud/package.json` (deps: `@esp-auto/contracts`, `@esp-auto/core`, `@cloudflare/containers`, `ulid`; dev: `wrangler`, `vitest`, `@cloudflare/vitest-pool-workers`)
- Create: `cloud/wrangler.jsonc`: `main: src/index.ts`; `compatibility_flags: ["nodejs_compat"]`; `durable_objects.bindings` `DEVICE_HUB→DeviceHub`, `AGENT→AgentContainer`; `migrations: [{tag:"v1", new_sqlite_classes:["DeviceHub","AgentContainer"]}]`; `containers: [{class_name:"AgentContainer", image:"../agent/Dockerfile", max_instances: 3}]` with the smallest instance type that has ≥ 2 GiB memory (check current names); `workflows: [{name:"recipe-run", binding:"RECIPE_RUN", class_name:"RecipeRunWorkflow"}]`; `d1_databases: [{binding:"DB", database_name:"esp-auto", migrations_dir:"migrations"}]`; `r2_buckets: [{binding:"FRAMES", bucket_name:"esp-auto-frames"}]`; `assets: {directory:"../web/dist", binding:"ASSETS", not_found_handling:"single-page-application", run_worker_first:["/api/*","/internal/*","/ws/*","/hooks/*"]}`; `triggers.crons: ["* * * * *"]`
- Create: `cloud/src/index.ts` (router, **frozen after this task**) that delegates by prefix: `/ws/*` → `routes/ws.ts`, `/api/recipes*` + `/hooks/*` + `/internal/recipes` → `recipes/routes.ts`, `/internal/*` → `routes/internal.ts`, `/api/*` → `routes/api.ts`; `scheduled` → `recipes/scheduler.ts`; exports `DeviceHub`, `AgentContainer`, `RecipeRunWorkflow`
- Create stubs that return 501 or throw `not_implemented`: `cloud/src/hub/DeviceHub.ts`, `cloud/src/agent/AgentContainer.ts`, `cloud/src/agent/startRun.ts` (`startAgentRun(env: Env, input: StartAgentRun): Promise<void>`), `cloud/src/recipes/{routes.ts,scheduler.ts,RecipeRunWorkflow.ts}`, `cloud/src/routes/{ws.ts,api.ts,internal.ts}`
- Create: `agent/Dockerfile` placeholder (`FROM node:22-slim`, `USER node`, `CMD ["node","-e","require('http').createServer((q,s)=>s.end('stub')).listen(8080)"]`)
- Create: `web/dist/index.html` placeholder, `packages/core/package.json` + `packages/core/src/index.ts` exporting the signatures from Task R1 that throw `not_implemented`

- [ ] **Step 1:** Write `cloud/test/smoke.test.ts`: `GET /api/rigs` returns 501; `GET /` returns the placeholder HTML
- [ ] **Step 2:** Run `pnpm --filter @esp-auto/cloud test`. Expected: FAIL
- [ ] **Step 3:** Implement the router and stubs
- [ ] **Step 4:** Run the tests, then `pnpm --filter @esp-auto/cloud exec wrangler deploy --dry-run`. Expected: PASS; dry run lists all bindings
- [ ] **Step 5:** Commit `feat(cloud): worker skeleton with all bindings and frozen router`

### Task 0.4: Simulators (fake bridge, fake phone)

**Files:**
- Create: `tools/sim/src/fakeBridge.ts`: CLI `sim-bridge --url wss://… --rig ID --token T [--fail-rate 0.1] [--latency 40]`. Sends `BridgeHello`, acks every `CmdEnvelope` (ok, or a random `AckError` at the fail rate), dedupes ids (last 32), logs commands as JSON lines to stdout, sends "ping" every 20 s
- Create: `tools/sim/src/fakePhone.ts`: CLI `sim-phone --url … --rig ID --token T --platform ios|android --frames ./dir`. Sends `PhoneHello`, answers `frame_req` by cycling through `dir/*.jpg` with OCR from the matching `*.ocr.json`, answers `clipboard_set` on android
- Create: `tools/sim/frames/ios-home/{0001.jpg,0001.ocr.json,...}` (5 portrait screenshots you take of an iOS-like UI, with hand-written OCR boxes)
- Test: `tools/sim/test/sims.test.ts` (runs both sims against an in-process `ws` server)

- [ ] **Step 1:** Write the tests: `fake bridge re-acks a duplicate id without logging a second execution`; `fake phone answers frame_req with a FrameResponse that parses and whose jpeg ≤ 512 KiB`
- [ ] **Step 2:** Run `pnpm --filter @esp-auto/sim test`. Expected: FAIL
- [ ] **Step 3:** Implement with the `ws` package, validating every message against the contracts
- [ ] **Step 4:** Run the tests. Expected: PASS
- [ ] **Step 5:** Commit `feat(sim): fake bridge and fake phone`, then merge Wave 0 to `main` and announce "contracts frozen"

---

## WAVE 1 — Spikes (run first inside their lanes; each gates a decision)

Spike code lives in `spikes/<id>/` and is never imported. Each spike ends with a short result note appended to `docs/spike-results.md` (one section per spike: setup, measurements, decision).

| Spike | Lane | Question | Pass criteria | If it fails |
|---|---|---|---|---|
| **S1** 👤 | F | Does the user's iPhone accept an **absolute mouse** BLE HID with AssistiveTouch on? Which `SYSTEM_KEYS.ios` entries work? | 20 taps at known normalized points land within 2% of target, and a 300 ms swipe scrolls a list. Each `ios` mapping is checked by hand | Default iOS mode = `rel_mouse`. Enable conditional task I4 (pointer finder) and C-side calibration (X1 step). Mark swipes unsupported on iOS ≥ 18 in rel mode |
| **S2** | A | Does the Agent SDK run in a Cloudflare Container, call an in-process MCP tool that returns an **image**, and finish? | Deployed Worker `POST /spike` gets the final result text; cold start < 15 s; warm request < 3 s overhead | Try the `@cloudflare/sandbox` route. If both fail, escalate: fall back to the Anthropic API Tool Runner inside the DO (spec change, needs the user) |
| **S3** 👤 | I | Can a ReplayKit **Broadcast Upload Extension** hold a WebSocket, answer on-demand frame requests and run Vision OCR inside its ~50 MB memory limit, for 30 min while other apps are foreground? | No extension crash in 30 min; p50 frame (1024 px, OCR on) < 800 ms; peak memory < 40 MB | Move OCR to the server (agent container, `tesseract.js`); the extension only sends JPEGs |
| **S4** | F | Do BLE HID and WSS/TLS together stay stable on the S3? | 1,000 tap commands over WSS while BLE is connected: 0 lost, p95 ack < 150 ms, free heap stable ±10 KB | Lower TLS buffer sizes, pin Wi-Fi to modem-sleep off, then try ESP-IDF instead of Arduino |
| **S5** 👤 | D | On the user's Android phone: does the BLE **touch digitizer** work, do the `SYSTEM_KEYS.android` entries work, and how often does MediaProjection consent prompt? | 20 taps within 1% of target; 2-finger-free swipe works; mappings checked; consent behavior recorded | Fall back to `abs_mouse` mode on Android; record consent prompts as an operational limit in the runbook |

---

## WAVE 1 — Lane F: Firmware (`firmware/`, branch `lane/firmware`)

PlatformIO env `s3` (`board = esp32-s3-devkitc-1`, `board_build.arduino.memory_type = qio_opi`, `board_upload.flash_size = 16MB`, `board_build.partitions = default_16MB.csv`) and env `native` for host unit tests. Libraries: `h2zero/NimBLE-Arduino@^2`, `bblanchon/ArduinoJson@^7`, `links2004/WebSockets`, `tzapu/WiFiManager`.

### Task F1: HID report building, keymap, gestures (pure logic)

**Files:**
- Create: `firmware/src/hid/ReportMap.h` (three report maps: `kTouchMap` = Digitizer Touch Screen, report 3, tip switch + contact id + X/Y 0..32767; `kAbsMouseMap` = Generic Desktop Mouse, report 3, 3 buttons + absolute X/Y 0..32767; `kRelMouseMap` = Mouse, report 4, 3 buttons + relative int8 X/Y + wheel. All three also carry keyboard report 1 (8-byte boot layout) and consumer report 2 (one 16-bit usage))
- Create: `firmware/src/hid/Keymap.{h,cpp}`, `firmware/src/hid/Gestures.{h,cpp}`
- Test: `firmware/test/test_native/test_hid.cpp`

**Interfaces — Produces:**
- `bool keymap::asciiToHid(char c, uint8_t& usage, uint8_t& mods)`: US layout; returns false outside `0x20–0x7E` and `\n` (= ENTER)
- `bool keymap::namedKey(const char* name, uint8_t& usage)` for `NamedKey`
- `uint8_t keymap::modsMask(const char* const* mods, size_t n)`: CTRL 0x01, SHIFT 0x02, ALT 0x04, GUI 0x08
- `uint16_t gestures::toLogical(float norm)`: `round(norm * 32767)`, clamped
- `std::vector<gestures::Point> gestures::swipePath(float x1, float y1, float x2, float y2, uint8_t steps)`: linear, includes both endpoints
- `std::vector<gestures::RelStep> gestures::relPath(float fromX, float fromY, float toX, float toY, float cpuX, float cpuY)`: int8 steps, |dx|,|dy| ≤ 20, sum equals the rounded target delta
- `std::vector<gestures::RelStep> gestures::homeTopLeft()`: 60 steps of (-127,-127)

- [ ] **Step 1: Write the failing tests**

```cpp
void test_keymap_lowercase_a(){ uint8_t u,m; TEST_ASSERT_TRUE(keymap::asciiToHid('a',u,m)); TEST_ASSERT_EQUAL_HEX8(0x04,u); TEST_ASSERT_EQUAL_HEX8(0,m); }
void test_keymap_uppercase_needs_shift(){ uint8_t u,m; keymap::asciiToHid('A',u,m); TEST_ASSERT_EQUAL_HEX8(0x04,u); TEST_ASSERT_EQUAL_HEX8(0x02,m); }
void test_keymap_rejects_non_ascii(){ uint8_t u,m; TEST_ASSERT_FALSE(keymap::asciiToHid((char)0xE9,u,m)); }
void test_newline_is_enter(){ uint8_t u,m; keymap::asciiToHid('\n',u,m); TEST_ASSERT_EQUAL_HEX8(0x28,u); }
void test_logical_bounds(){ TEST_ASSERT_EQUAL(0,gestures::toLogical(0)); TEST_ASSERT_EQUAL(32767,gestures::toLogical(1)); TEST_ASSERT_EQUAL(32767,gestures::toLogical(1.2f)); }
void test_swipe_path_endpoints(){ auto p=gestures::swipePath(.1f,.9f,.1f,.2f,20); TEST_ASSERT_EQUAL(20,p.size()); TEST_ASSERT_FLOAT_WITHIN(1e-4,.9f,p.front().y); TEST_ASSERT_FLOAT_WITHIN(1e-4,.2f,p.back().y); }
void test_rel_path_sums_to_target(){ auto s=gestures::relPath(0,0,.5f,.25f,1000,2000); int sx=0,sy=0; for(auto&r:s){sx+=r.dx;sy+=r.dy; TEST_ASSERT_TRUE(abs(r.dx)<=20&&abs(r.dy)<=20);} TEST_ASSERT_EQUAL(500,sx); TEST_ASSERT_EQUAL(500,sy); }
```

- [ ] **Step 2:** Run `pio test -e native -f test_native`. Expected: FAIL
- [ ] **Step 3:** Implement `Keymap.cpp` and `Gestures.cpp` with the signatures above. Report maps are byte arrays copied from the HID usage tables; add a comment naming each usage
- [ ] **Step 4:** Run the tests. Expected: PASS
- [ ] **Step 5:** Commit `feat(firmware): keymap, gestures, report maps`

### Task F2: BLE HID device with three pointer modes

**Files:** Create `firmware/src/hid/BleHid.{h,cpp}`, `firmware/src/store/Settings.{h,cpp}` (NVS namespace `pb`: `mode`, `cpuX`, `cpuY`, `srv`, `rig`, `tok`). Test: `firmware/test/test_native/test_settings.cpp` (Settings over an in-memory backend).

**Interfaces — Produces:** `class BleHid { bool begin(PointerMode m, const char* macSuffix); bool connected(); void key(uint8_t usage, uint8_t mods); void consumer(uint16_t usage); void touch(bool down, uint16_t x, uint16_t y); void absMouse(uint8_t buttons, uint16_t x, uint16_t y); void relMouse(uint8_t buttons, int8_t dx, int8_t dy); void releaseAll(); std::function<void(bool)> onConnChange; }`. `Settings::mode()` defaults to `rel_mouse` until S1/S5 say otherwise; it is set per rig through `set_mode`.

- [ ] **Step 1:** Test `test_settings_roundtrip_mode`: write `abs_mouse`, reload, read `abs_mouse`; `test_settings_default_mode_rel`
- [ ] **Step 2:** Run `pio test -e native -f test_native`. Expected: FAIL
- [ ] **Step 3:** Implement Settings, then BleHid with NimBLE `NimBLEHIDDevice`: bonding on (Just Works), appearance by mode (keyboard + pointer), name `PhoneBridge-XXXX-<M>`, report map chosen by mode, input reports sent with a 15 ms minimum spacing
- [ ] **Step 4:** Run tests (PASS), then `pio run -e s3` (builds) and flash 👤. Manually pair with each phone; check that the name suffix matches the mode
- [ ] **Step 5:** Commit `feat(firmware): BLE HID device with touch/abs/rel modes`

### Task F3: Command protocol and executor

**Files:** Create `firmware/src/proto/Command.{h,cpp}` (parse a `CmdEnvelope` JSON into `struct Command`, serialize `DeviceAck`), `firmware/src/exec/Executor.{h,cpp}` (FIFO of 8; one command at a time; dedup ring of 32 ids; drives `BleHid` through an `IHid` interface so it can be faked). Test: `firmware/test/test_native/test_exec.cpp` with `FakeHid` and a fake clock.

**Interfaces — Consumes:** F1 functions, `BleHid` through `IHid`. **Produces:** `void Executor::submit(const char* json, AckSink sink)`, `void Executor::onLinkDown()`, `void Executor::loop(uint32_t nowMs)`.

- [ ] **Step 1: Write the failing tests**

```cpp
void test_duplicate_id_reacked_not_executed(){ ex.submit(TAP_ID1,sink); run(); ex.submit(TAP_ID1,sink); run(); TEST_ASSERT_EQUAL(1,hid.taps); TEST_ASSERT_EQUAL(2,sink.acks); TEST_ASSERT_TRUE(sink.last.ok); }
void test_disconnect_releases_all(){ ex.submit(LONG_PRESS_2000,sink); runFor(100); ex.onLinkDown(); TEST_ASSERT_EQUAL(1,hid.releaseAllCalls); TEST_ASSERT_FALSE(hid.fingerDown); }
void test_type_non_ascii_rejected_bad_command(){ ex.submit(TYPE_E_ACUTE,sink); run(); TEST_ASSERT_FALSE(sink.last.ok); TEST_ASSERT_EQUAL_STRING("bad_command",sink.last.err); }
void test_set_rel_calibration_rejected_outside_rel_mode(){ /* mode touch */ ex.submit(SET_REL_CAL,sink); run(); TEST_ASSERT_EQUAL_STRING("unsupported_in_mode",sink.last.err); }
void test_ble_disconnected_ack(){ hid.isConnected=false; ex.submit(TAP_ID2,sink); run(); TEST_ASSERT_EQUAL_STRING("ble_disconnected",sink.last.err); }
void test_tap_timing(){ ex.submit(TAP_HOLD_60,sink); run(); TEST_ASSERT_UINT32_WITHIN(20,60,hid.lastDownMs); }
```

- [ ] **Step 2:** Run `pio test -e native -f test_native`. Expected: FAIL
- [ ] **Step 3:** Implement. A tap in `touch` mode is touch-down, hold, touch-up. In `abs_mouse` mode it is move, button-down, hold, button-up. In `rel_mouse` mode it is `homeTopLeft`, then `relPath`, then click. `type` sends one key-down/key-up pair per char with `charDelayMs`. `set_mode` acks, writes NVS and restarts after 200 ms
- [ ] **Step 4:** Run the tests. Expected: PASS
- [ ] **Step 5:** Commit `feat(firmware): command parser and executor with dedup and safe release`

### Task F4: Wi-Fi provisioning and WSS client

**Files:** Create `firmware/src/net/Provisioning.{h,cpp}` (WiFiManager portal `PhoneBridge-Setup`, custom fields: server origin, rigId, bridge token; BOOT button held 5 s = reset), `firmware/src/net/WsClient.{h,cpp}` (connect `wss://<srv>/ws/bridge?rig=<rig>` with `Authorization: Bearer <tok>`; send `BridgeHello` on open; "ping" every 20 s; reconnect backoff 1, 2, 4 … 30 s with ±20% jitter), `firmware/src/main.cpp` (wires everything; `Executor::onLinkDown` on WS close). Test: `firmware/test/test_native/test_backoff.cpp`.

- [ ] **Step 1:** Test `test_backoff_sequence_caps_at_30s` (1, 2, 4, 8, 16, 30, 30 within jitter bounds) and `test_backoff_resets_after_open`
- [ ] **Step 2:** Run `pio test -e native -f test_native`. Expected: FAIL
- [ ] **Step 3:** Implement. TLS uses the CA bundle (`esp_crt_bundle`); never `setInsecure`
- [ ] **Step 4:** Tests PASS. 👤 Flash, provision against the deployed Worker from C2, and check the bridge shows online in `GET /internal/rigs/:id/status`. Run S4 here if not done yet
- [ ] **Step 5:** Commit `feat(firmware): captive-portal provisioning and resilient WSS client`

### Task F5: OTA update

**Files:** Create `firmware/src/ota/Ota.{h,cpp}` (on `ota` command: ack immediately, download over HTTPS with `HTTPUpdate`, verify SHA-256 before switching partitions, send `ota_progress` events, reboot). Test: `test_ota_rejects_sha_mismatch` using a fake stream.

- [ ] **Step 1–4:** Test, see it fail, implement, see it pass with `pio test -e native`. 👤 Do one real OTA from an R2 public URL
- [ ] **Step 5:** Commit `feat(firmware): verified OTA`

---

## WAVE 1 — Lane C: Cloud core (`cloud/src/hub`, `routes`, `auth`, `db`; branch `lane/cloud`)

Tests use `@cloudflare/vitest-pool-workers` with local D1/R2/DO and the `ws` client from `tools/sim` where useful.

### Task C1: D1 schema, auth, rig management

**Files:** Create `cloud/migrations/0001_init.sql`, `cloud/src/db.ts`, `cloud/src/auth.ts`, `cloud/src/routes/api.ts` (rig handlers only). Test: `cloud/test/routes/rigs.test.ts`, `cloud/test/routes/auth.test.ts`.

Schema (exact): `rigs(id TEXT PK, name TEXT, platform TEXT CHECK(platform IN ('ios','android')), bridge_token_hash TEXT, phone_token_hash TEXT, created_at INTEGER)`; `runs(id TEXT PK, rig_id TEXT, kind TEXT, status TEXT, prompt TEXT, recipe_id TEXT, recipe_version INTEGER, summary TEXT, started_at INTEGER, ended_at INTEGER)`; `run_events(run_id TEXT, seq INTEGER, ts INTEGER, json TEXT, PRIMARY KEY(run_id, seq))`; `approvals(id TEXT PK, run_id TEXT, rig_id TEXT, summary TEXT, frame_key TEXT, status TEXT, created_at INTEGER, decided_at INTEGER)`.

**Interfaces — Produces:** `requireAccess(req, env): Promise<{email: string}>` (validates the `Cf-Access-Jwt-Assertion` JWT against `https://<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs` and `ACCESS_AUD`; in `vitest` a test key pair is injected); `requireInternal(req, env): void` (constant-time compare against `INTERNAL_TOKEN`); `verifyRigToken(env, rigId, role: "bridge"|"phone", token): Promise<boolean>`; `newRunId(): string` (ULID).

- [ ] **Step 1: Write the failing tests:** `POST /api/rigs returns tokens once and stores only hashes` (row's `bridge_token_hash` ≠ token, = sha256(token)); `api without Access JWT → 401`; `internal with wrong token → 401`; `phonePairingUri matches phonebridge://pair?u=…&r=…&t=…`
- [ ] **Step 2:** Run `pnpm --filter @esp-auto/cloud test -- routes`. Expected: FAIL
- [ ] **Step 3:** Implement
- [ ] **Step 4:** Tests PASS
- [ ] **Step 5:** Commit `feat(cloud): schema, auth, rig management`

### Task C2: DeviceHub — sockets, command routing, acks, status

**Files:** Create `cloud/src/hub/DeviceHub.ts`, `cloud/src/hub/pending.ts` (map of id → resolver + timer), `cloud/src/routes/ws.ts`. Test: `cloud/test/hub/commands.test.ts`.

**Interfaces — Produces (DO RPC, used by lanes R and A through `cloud/src/hub/client.ts`):**
`class DeviceHub extends DurableObject { fetch(req) /* WS upgrade: tags bridge|phone|ui, hibernation API, setWebSocketAutoResponse("ping","pong") */; sendCommand(input: CommandInput): Promise<DeviceAck>; getFrame(opts): Promise<Frame>; setClipboard(text: string): Promise<void>; status(): Promise<RigStatus>; stop(): Promise<void>; resume(): Promise<void>; setActiveRun(runId: string|null): Promise<void>; appendRunEvent(runId: string, ev: RunEvent): Promise<StoredRunEvent>; }`
plus `hubFor(env, rigId): DurableObjectStub<DeviceHub>` (`env.DEVICE_HUB.getByName(rigId)`) and `class DoHubClient implements HubClient`.

- [ ] **Step 1: Write the failing tests**

```ts
test("sendCommand forwards a CmdEnvelope and resolves on matching ack", ...)      // fake bridge socket receives {t:"cmd",id,cmd}; replies ack → resolves ok
test("commands are serialized: second is not sent before first ack", ...)
test("ack timeout = 5000 + durationMs → {ok:false, err:'timeout'}", ...)        // swipe durationMs 1000 → times out at 6000 with fake timers
test("bridge offline → rejects with bridge_offline", ...)
test("paused rig rejects with paused; resume clears it", ...)
test("stop sends release_all and sets paused", ...)
test("command with runId appends a 'command' RunEvent and pushes it to ui sockets", ...)
test("second bridge connection replaces the first (old socket closed 4000)", ...)
test("status reflects hello: fw, mode, bleConnected, lastSeen", ...)
```

- [ ] **Step 2:** Run `pnpm --filter @esp-auto/cloud test -- hub`. Expected: FAIL
- [ ] **Step 3:** Implement. Keep RigStatus and the event sequence in DO SQLite storage so they survive hibernation. Mirror every RunEvent to D1 `run_events`. Rate-limit to 10 commands/s
- [ ] **Step 4:** Tests PASS; also run `sim-bridge` against `wrangler dev` and send one tap through `POST /internal/rigs/:id/commands`
- [ ] **Step 5:** Commit `feat(cloud): DeviceHub command routing with serialization, timeouts, kill switch`

### Task C3: Frames, clipboard and storage

**Files:** Modify `cloud/src/hub/DeviceHub.ts` (getFrame, setClipboard), create `cloud/src/hub/frames.ts` (base64 decode, `w>h` landscape check, R2 put at `frames/<rigId>/<yyyymmdd>/<ulid>.jpg`). Test: `cloud/test/hub/frames.test.ts`.

- [ ] **Step 1: Write the failing tests:** `getFrame rejects with phone_offline when no phone socket`; `frame request is sent only after previous ack` (a pending command blocks `frame_req` until its ack); `frame stored in R2 and Frame.frameKey returned`; `frame_err not_broadcasting → rejects phone_offline`; `frame timeout 5000 + settleMs → phone_offline`; `setClipboard on ios rig → unsupported_on_platform`; `getFrame with runId appends a 'frame' RunEvent`
- [ ] **Step 2:** Run `pnpm --filter @esp-auto/cloud test -- frames`. Expected: FAIL
- [ ] **Step 3:** Implement
- [ ] **Step 4:** Tests PASS, including against `sim-phone`
- [ ] **Step 5:** Commit `feat(cloud): on-demand frames to R2, clipboard relay`

### Task C4: Internal API and approvals

**Files:** Create `cloud/src/routes/internal.ts` (all `/internal/*` routes from the contract except `/internal/recipes`), `cloud/src/hub/approvals.ts`. Test: `cloud/test/routes/internal.test.ts`.

- [ ] **Step 1: Write the failing tests:** `POST /internal/rigs/:id/commands validates with CommandInput (400 on bad body)`; `approval created → RunEvent approval pending pushed to ui`; `GET /internal/approvals/:id?waitMs=… long-polls and returns approved after POST /api/approvals/:id`; `approval older than 10 min → expired`; `deciding an approval twice is a no-op (second returns 409, status unchanged)`; `POST /internal/runs/:id/events persists with increasing seq`
- [ ] **Step 2:** Run `pnpm --filter @esp-auto/cloud test -- internal`. Expected: FAIL
- [ ] **Step 3:** Implement. Long-polling waits inside the DeviceHub (approvals belong to the rig) using a resolver map plus an alarm for expiry
- [ ] **Step 4:** Tests PASS
- [ ] **Step 5:** Commit `feat(cloud): internal API and approval workflow`

### Task C5: Public API — runs, snapshot, stop, frames, UI socket

**Files:** Modify `cloud/src/routes/api.ts`. Test: `cloud/test/routes/api.test.ts`.

**Interfaces — Consumes:** `startAgentRun(env, input)` from `cloud/src/agent/startRun.ts` (Lane A; it is a stub until A1 merges, so tests mock it).

- [ ] **Step 1: Write the failing tests:** `POST /api/runs creates a queued run, sets activeRunId and calls startAgentRun with kind 'agent' and the rig platform`; `POST /api/runs while another run is active → 409`; `POST /api/rigs/:id/stop cancels the active run (status cancelled) and pauses`; `GET /api/frames/:key (frameKey URL-encoded, since it contains slashes) streams image/jpeg from R2; unknown key → 404`; `GET /api/runs/:id returns events in seq order`
- [ ] **Step 2:** Run `pnpm --filter @esp-auto/cloud test -- api`. Expected: FAIL
- [ ] **Step 3:** Implement. Stop also calls `POST /runs/:runId/cancel` on the AgentContainer and `RECIPE_RUN.get(runId).terminate()` (ignore not-found)
- [ ] **Step 4:** Tests PASS
- [ ] **Step 5:** Commit `feat(cloud): public API for runs, snapshot, stop, frames`

---

## WAVE 1 — Lane R: Actions and Recipes (`packages/core`, `cloud/src/recipes`; branch `lane/recipes`)

### Task R1: `@esp-auto/core` — performAction, findText, approvalGate

**Files:** Create `packages/core/src/{performAction.ts,findText.ts,approvalGate.ts,coords.ts,index.ts}`. Test: `packages/core/test/*.test.ts` with a `FakeHub implements HubClient` that records commands and serves scripted frames.

**Interfaces — Produces (Lane A tools and the recipe workflow call these):**
- `performAction(action: Action, env: ActionEnv): Promise<ActionResult>` where `ActionEnv = { hub: HubClient; platform: Platform; pointerMode: PointerMode; params?: Record<string,string>; runId?: string; sleep(ms: number): Promise<void>; lastFrame?: Frame }` (callers fill `pointerMode` from `RigStatus.bridge.mode`) and `ActionResult = { ok: true; frame?: Frame } | { ok: false; error: ActionError; detail: string; frame?: Frame }`
- `findText(ocr: OcrBox[], text: string, occurrence = 1): OcrBox | null`: case-insensitive, whitespace collapsed; exact matches rank before substring matches; ties broken top-to-bottom, then left-to-right
- `approvalGate(i: { target: {x:number;y:number} | null; text?: string; ocr: OcrBox[] }): { required: boolean; keyword?: string }`: the Global Constraints keyword list and the 0.08 proximity rule
- `pxToNorm(p: {x:number;y:number}, frame: {w:number;h:number}): {x:number;y:number}`, `normToPx(...)`
- `renderParams(text: string, params: Record<string,string>): string`: `{{name}}` substitution; throws on an unknown param

Behavior to implement: `tap_text` takes a fresh frame (`ocr:true`), finds the box and taps its center. `run_shortcut` (ios) sends GUI+SPACE, sleeps 500, types the name, sleeps 700, sends ENTER. `open_app` on ios is the same Spotlight flow; on android it sends `SYSTEM_KEYS.android.search`, sleeps 700, types, sleeps 700, sends ENTER. `type` with non-ASCII uses `hub.setClipboard` then CTRL+V on android and returns `non_ascii_text` on ios. `expect` polls frames every 700 ms until `timeoutMs`. Before any pointer action, if `lastFrame` exists and `w > h`, return `landscape_unsupported`. `swipe` on `ios` with `pointerMode === "rel_mouse"` returns `unsupported_on_platform` (iOS 18 turns relative drags into taps). Hub errors map as `bridge_offline|phone_offline|paused` to the same ActionError and everything else to `bridge_error`.

- [ ] **Step 1: Write the failing tests**

```ts
test("tap_text taps the center of the matched box", ...)          // box {x:.4,y:.8,w:.2,h:.04} → tap {x:.5,y:.82}
test("tap_text missing → text_not_found with frame attached", ...)
test("findText prefers exact over substring", () => expect(findText([box("Send later"),box("Send")],"send")!.text).toBe("Send"));
test("run_shortcut on ios sends GUI+SPACE, type name, ENTER", ...)
test("run_shortcut on android → unsupported_on_platform", ...)
test("non-ASCII text on iOS returns non_ascii_text", ...)
test("non-ASCII text on android uses setClipboard then CTRL+V", ...)
test("expect absent:true succeeds once text disappears", ...)
test("expect times out → expect_timeout", ...)               // fake sleep advances a virtual clock
test("landscape lastFrame → landscape_unsupported for tap", ...)
test("swipe on ios in rel_mouse mode → unsupported_on_platform", ...)
test("maps phone_offline", ...)
test("approvalGate flags 'Send' within 0.08", () => expect(approvalGate({target:{x:.5,y:.9},ocr:[box("Send",.45,.88,.1,.04)]})).toEqual({required:true,keyword:"send"}));
test("approvalGate ignores 'Sender' (whole word only)", ...)
test("renderParams throws on unknown param", ...)
```

- [ ] **Step 2:** Run `pnpm --filter @esp-auto/core test`. Expected: FAIL
- [ ] **Step 3:** Implement
- [ ] **Step 4:** Tests PASS
- [ ] **Step 5:** Commit `feat(core): shared action executor, OCR text matching, approval gate`, then merge to `main` (unblocks A2)

### Task R2: Recipe storage, RecipeRunWorkflow, schedules, webhooks

**Files:** Create `cloud/migrations/0002_recipes.sql` (`recipes(id PK, name, platform, active_version, webhook_token_hash, created_at)`, `recipe_versions(recipe_id, version, body_json, status CHECK IN ('draft','active','retired'), created_by CHECK IN ('user','agent'), created_at, PRIMARY KEY(recipe_id, version))`, `schedules(recipe_id PK, rig_id, cron, params_json, next_run_at)`), `cloud/src/recipes/{routes.ts,RecipeRunWorkflow.ts,scheduler.ts,cron.ts,store.ts}`. Test: `cloud/test/recipes/*.test.ts`.

**Interfaces — Produces:** `startRecipeRun(env, {rigId, recipeId, version?, params, trigger: "manual"|"schedule"|"webhook"}): Promise<{runId}>`; workflow params `{ runId, rigId, recipeId, version, params }`; `nextCronTime(expr: string, after: number): number` (5-field cron, UTC).

- [ ] **Step 1: Write the failing tests:** `PUT /api/recipes/:id stores a new user version as draft; promote makes it active`; `invalid recipe body → 400 with zod issues`; `workflow runs every step via performAction and emits recipe_step events`; `step with approve:true creates an approval and waits; denied → run failed with approval_denied`; `failed expect at index 3 → run failed and startAgentRun called with kind 'repair', failedIndex 3`; `scheduler starts due schedules once per minute and advances next_run_at`; `nextCronTime("0 7 * * *", t)`; `webhook with wrong token → 401`; `POST /internal/recipes saves an agent draft (created_by 'agent', status 'draft', never active)`
- [ ] **Step 2:** Run `pnpm --filter @esp-auto/cloud test -- recipes`. Expected: FAIL
- [ ] **Step 3:** Implement. Each recipe step is one `step.do("s<i>", { retries: { limit: 0 } }, ...)`; the workflow keeps `lastFrame` in its step results. Refuse to start when a run is already active on the rig (409)
- [ ] **Step 4:** Tests PASS
- [ ] **Step 5:** Commit `feat(recipes): versioned recipes, replay workflow, schedules, webhooks`

### Task R3: Repair handoff and promotion loop

**Files:** Create `cloud/src/recipes/repairPrompt.ts`. Test: `cloud/test/recipes/repair.test.ts`. Needs A3 merged (the agent can run against a rig).

**Interfaces — Produces:** `buildRepairPrompt(recipe: Recipe, failedIndex: number, error: ActionError, params: Record<string,string>): string`. It contains the recipe JSON, the failed step, the instruction "finish the original goal from the current screen, then call save_recipe with a corrected full recipe", and the param values with any value marked secret replaced by `***`.

- [ ] **Step 1:** Tests: `repair prompt includes failed step index and error`; `repair run that calls save_recipe produces draft version N+1 linked by recipe_id`; `draft is not used by schedules until promoted`
- [ ] **Step 2:** Run `pnpm --filter @esp-auto/cloud test -- repair`. Expected: FAIL
- [ ] **Step 3:** Implement
- [ ] **Step 4:** Tests PASS
- [ ] **Step 5:** Commit `feat(recipes): agent repair handoff producing draft versions`

---

## WAVE 1 — Lane A: Agent (`agent/`, `cloud/src/agent`; branch `lane/agent`)

### Task A1: Agent container and AgentContainer DO (includes spike S2)

**Files:** Create `agent/package.json` (`@anthropic-ai/claude-agent-sdk`, `zod`, `@esp-auto/contracts`, `@esp-auto/core`), `agent/Dockerfile` (node:22-slim, `pnpm deploy` the agent package, `USER node`, `EXPOSE 8080`), `agent/src/server.ts`, `agent/src/runner.ts`, `cloud/src/agent/AgentContainer.ts` (extends `Container` from `@cloudflare/containers`, `defaultPort = 8080`, `sleepAfter = "15m"`, `envVars` = `ANTHROPIC_API_KEY`, `INTERNAL_TOKEN`, `HUB_BASE_URL`), `cloud/src/agent/startRun.ts`. Test: `agent/test/server.test.ts`, `cloud/test/agent/startRun.test.ts`.

**Interfaces — Produces:** container HTTP `POST /runs` (body `StartAgentRun`) → 202 and runs in the background; `POST /runs/:runId/cancel` → 204 (aborts with an `AbortController`); `GET /healthz` → 200. `startAgentRun(env, input)` = `getContainer(env.AGENT, input.rigId).fetch(POST /runs)`. **Runner contract:** `runAgent(input: StartAgentRun, deps: { hub: HubClient; events: (ev: RunEvent) => Promise<void>; signal: AbortSignal; queryImpl?: typeof query }): Promise<{ outcome: "succeeded"|"failed"|"cancelled"; summary: string }>`.

- [ ] **Step 1:** Run spike S2 in `spikes/s2-agent-container/` (one tool `ping_image` returning a 1×1 PNG `image` block); record results in `docs/spike-results.md`
- [ ] **Step 2: Write the failing tests:** `POST /runs validates StartAgentRun (400 on bad body)`; `runAgent emits status running then done` with `queryImpl` faked to yield a `result` message; `cancel aborts and emits done cancelled`; `startAgentRun posts to the container for the rig's DO name`
- [ ] **Step 3:** Run `pnpm --filter @esp-auto/agent test` and `pnpm --filter @esp-auto/cloud test -- agent`. Expected: FAIL
- [ ] **Step 4:** Implement. `query` options: `model: "claude-opus-5-5"`, `tools: []`, `mcpServers: { phone: phoneServer }`, `allowedTools: ["mcp__phone__*", "Skill"]`, `cwd: "/home/node/workspace"`, `settingSources: ["project"]`, `maxTurns: 60`, `abortController`. Forward assistant text as `agent_text` events. Check option names against https://code.claude.com/docs/en/agent-sdk before coding
- [ ] **Step 5:** Tests PASS. 👤 `wrangler deploy` and `wrangler secret put` for each secret
- [ ] **Step 6:** Commit `feat(agent): Agent SDK container server and AgentContainer wiring`

### Task A2: MCP phone tools

**Files:** Create `agent/src/hubHttp.ts` (`class HttpHubClient implements HubClient` calling `/internal/rigs/:rigId/*` with `INTERNAL_TOKEN`), `agent/src/tools/phoneServer.ts` (`createSdkMcpServer({ name: "phone", tools })`), `agent/src/tools/state.ts` (per-run `lastFrame`, the last screen's pixel size, and the approved-step token). Test: `agent/test/tools.test.ts` (calls each tool handler directly with a `FakeHub`).

**Tool set (exact names; Claude sees `mcp__phone__<name>`):** `screen {ocr?: boolean}` → `image` block (JPEG) + `text` block listing OCR boxes in **pixel** coords of that image + `w×h`; `tap {x,y}` (pixels); `tap_text {text, occurrence?}`; `long_press {x,y,holdMs?}`; `swipe {x1,y1,x2,y2,durationMs?}`; `type_text {text}`; `press_key {key, mods?}`; `system {action}`; `run_shortcut {name}`; `open_app {name}`; `wait_for {text, timeoutMs?, absent?}`; `request_approval {summary}`; `save_recipe {name, params, steps}`; `finish {outcome: "succeeded"|"failed", summary}`. `screen` is marked `readOnlyHint: true`. Every pointer tool requires a prior `screen` in the run (error `call screen first`). Each tool converts pixels with `pxToNorm`, calls `performAction`, and returns `isError: true` with the `ActionError` and detail on failure. After each successful action the tool returns a fresh small screenshot (`maxSide 768`) so Claude sees the result.

- [ ] **Step 1: Write the failing tests:** `tap converts pixels using last screen size` (screen 512×1024, tap 256,512 → norm .5,.5); `pointer tool before screen → isError 'call screen first'`; `screen returns image + OCR text with pixel boxes`; `save_recipe validates with RecipeDraft and posts /internal/recipes`; `finish records outcome for runAgent`; `tool errors surface ActionError code in text`
- [ ] **Step 2:** Run `pnpm --filter @esp-auto/agent test -- tools`. Expected: FAIL
- [ ] **Step 3:** Implement
- [ ] **Step 4:** Tests PASS
- [ ] **Step 5:** Commit `feat(agent): MCP phone tools over shared core actions`

### Task A3: Approval gate hook

**Files:** Create `agent/src/hooks/approval.ts`. Test: `agent/test/approval.test.ts`.

**Interfaces — Produces:** `makeApprovalHook(state, hub, events): <SDK PreToolUse hook>`. For `mcp__phone__tap|tap_text|long_press` it runs `approvalGate` against `state.lastFrame` OCR. When approval is required and the next action isn't already approved, it **denies** with reason `approval_required: "<keyword>" near target. Call request_approval with a one-line summary first.` `request_approval` posts `/internal/approvals`, long-polls until decided, sets the approved token for exactly one following pointer action, and returns `approved` or `denied`.

- [ ] **Step 1: Write the failing tests:** `tap on 'Send' without approval is denied with approval_required`; `after approved request_approval the next tap passes and the one after is gated again`; `denied approval → tool returns approval_denied and the run status returns to running`; `tap far from keywords is allowed`
- [ ] **Step 2:** Run `pnpm --filter @esp-auto/agent test -- approval`. Expected: FAIL
- [ ] **Step 3:** Implement with the SDK's PreToolUse hook (check the hooks reference for the current hook signature); emit `status waiting_approval` while waiting
- [ ] **Step 4:** Tests PASS
- [ ] **Step 5:** Commit `feat(agent): approval gate for irreversible taps`

### Task A4: System prompt and platform skills

**Files:** Create `agent/src/prompt.ts` (`buildSystemPrompt(input: StartAgentRun, status: RigStatus): string`), `agent/workspace/.claude/skills/ios-basics/SKILL.md`, `agent/workspace/.claude/skills/android-basics/SKILL.md`, `agent/workspace/.claude/skills/recipes/SKILL.md`. Test: `agent/test/prompt.test.ts`.

Prompt rules (exact intent; wording is the implementer's): look before acting (`screen` first and after every surprise); prefer `run_shortcut`/`open_app`, then `tap_text`, then raw `tap`; one action per step; never guess hidden text; stop and `finish failed` when `phone_offline`, `bridge_offline` or `paused`; call `request_approval` before anything that sends, pays, deletes or posts; when a task succeeds and is repeatable, offer a recipe with `save_recipe` using `tap_text` and `expect` checkpoints. Skills cover: iOS (Spotlight, Shortcuts, AssistiveTouch pointer behavior, keyboard eject toggle, no system back so use in-app back buttons or a swipe from the left edge) and Android (Home/Back/Recents keys, search-to-launch, clipboard paste).

- [ ] **Step 1:** Tests: `prompt names the platform and screen size`; `repair prompt section present only for kind 'repair'`; `skills directory contains SKILL.md with name/description frontmatter`
- [ ] **Step 2:** Run `pnpm --filter @esp-auto/agent test -- prompt`. Expected: FAIL
- [ ] **Step 3:** Implement
- [ ] **Step 4:** Tests PASS
- [ ] **Step 5:** Commit `feat(agent): system prompt and platform skills`

### Task A5: End-to-end against simulators

**Files:** Create `agent/test/e2e.sim.test.ts` (opt-in with `E2E=1`; needs `ANTHROPIC_API_KEY`, deployed or `wrangler dev` Worker, `sim-bridge`, `sim-phone` on `tools/sim/frames/ios-home`).

- [ ] **Step 1:** Write the test: prompt "Open Settings" against frames whose OCR includes `Settings`. Expect at least one `screen` call, a `tap_text`/`open_app` command logged by `sim-bridge`, and outcome `succeeded`
- [ ] **Step 2:** Run `E2E=1 pnpm --filter @esp-auto/agent test -- e2e`. Expected: PASS (real API call, costs cents)
- [ ] **Step 3:** Commit `test(agent): simulator end-to-end`

---

## WAVE 1 — Lane I: iOS app (`apps/ios`; branch `lane/ios`)

XcodeGen `project.yml` with targets `PhoneBridge` (app) and `PhoneBridgeBroadcast` (Broadcast Upload Extension), App Group `group.<bundle-prefix>.phonebridge` shared by both. Testable logic lives in the local Swift package `apps/ios/PhoneBridgeKit` (`swift test` runs on macOS). 👤 needs the Apple team ID and bundle prefix.

### Task I1: Pairing and app shell

**Files:** `apps/ios/project.yml`, `apps/ios/PhoneBridge/{App.swift,PairView.swift,StatusView.swift,SetupChecklistView.swift}`, `apps/ios/PhoneBridgeKit/Sources/PhoneBridgeKit/{PairingPayload.swift,SharedConfig.swift}`. Test: `PhoneBridgeKit/Tests/PairingPayloadTests.swift`.

**Interfaces — Produces:** `PairingPayload.parse(_ uri: String) throws -> PairingPayload {origin, rigId, token}`; `SharedConfig` (App Group defaults for origin/rigId; token in a shared Keychain access group).

- [ ] **Step 1:** Tests: `testParsesValidUri`, `testRejectsWrongScheme`, `testRejectsHttpOrigin` (https only)
- [ ] **Step 2:** Run `swift test --package-path apps/ios/PhoneBridgeKit`. Expected: FAIL
- [ ] **Step 3:** Implement, plus a QR scan view (`AVCaptureMetadataOutput`), a status view and a checklist (AssistiveTouch on, Bluetooth paired to `PhoneBridge-…`, broadcast started via `RPSystemBroadcastPickerView` preselecting the extension)
- [ ] **Step 4:** Tests PASS; `xcodegen && xcodebuild -scheme PhoneBridge -destination 'generic/platform=iOS' build` succeeds
- [ ] **Step 5:** Commit `feat(ios): pairing and app shell`

### Task I2: Broadcast extension frame server (includes spike S3)

**Files:** `apps/ios/PhoneBridgeBroadcast/SampleHandler.swift`, `PhoneBridgeKit/Sources/PhoneBridgeKit/{FrameStore.swift,FrameEncoder.swift,HubClient.swift,Messages.swift}`. Tests: `FrameStoreTests.swift`, `FrameEncoderTests.swift`, `MessagesTests.swift` (decode and encode every relevant fixture from `contracts/fixtures`, copied into test resources by a build script).

**Interfaces — Produces:** `FrameStore` (keeps only the latest `CVPixelBuffer` + arrival time; `func latest(after settle: Duration) async -> (CVPixelBuffer, Date)?` waits `settleMs`, then returns the newest buffer); `FrameEncoder.encode(_ buf: CVPixelBuffer, maxSide: Int, quality: Double) throws -> (Data, Int, Int)` (lowers quality in steps of 0.1 until ≤ 512 KiB, else throws `tooLarge`); `HubClient` (URLSessionWebSocketTask to `/ws/phone?rig=…` with Bearer; sends `PhoneHello` with `caps.clipboard=false`; reconnects with backoff 1→30 s).

- [ ] **Step 1:** Tests: `testReturnsBufferArrivingDuringSettle`; `testEncoderRespectsMaxSide` (2556 px tall buffer, maxSide 1024 → h == 1024); `testEncoderShrinksQualityToFit`; `testMessagesRoundTripFixtures`
- [ ] **Step 2:** Run `swift test --package-path apps/ios/PhoneBridgeKit`. Expected: FAIL
- [ ] **Step 3:** Implement; SampleHandler feeds `.video` buffers into FrameStore and answers `frame_req` through HubClient. Keep memory flat: reuse one `CIContext` and never hold more than one buffer
- [ ] **Step 4:** Tests PASS. 👤 Run S3 on the device and record the results
- [ ] **Step 5:** Commit `feat(ios): broadcast extension on-demand frames`

### Task I3: On-device OCR

**Files:** `PhoneBridgeKit/Sources/PhoneBridgeKit/OcrRunner.swift`. Test: `OcrRunnerTests.swift` with a rendered test image containing "Send" at a known rect.

**Interfaces — Produces:** `OcrRunner.run(_ image: CGImage) throws -> [OcrBox]` (`VNRecognizeTextRequest`, `.fast` level, `usesLanguageCorrection = false`; converts Vision's bottom-left normalized boxes to top-left).

- [ ] **Step 1:** Test `testFindsSendWithTopLeftBox` (box y within 0.02 of expected)
- [ ] **Step 2:** Run `swift test --package-path apps/ios/PhoneBridgeKit`. Expected: FAIL
- [ ] **Step 3:** Implement; wire into the frame response when `ocr == true`
- [ ] **Step 4:** Tests PASS; check extension memory on device stays under 40 MB 👤
- [ ] **Step 5:** Commit `feat(ios): on-device OCR in frame responses`

### Task I4 (conditional — only if S1 fails): Pointer finder for rel_mouse

**Files:** `PhoneBridgeKit/Sources/PhoneBridgeKit/PointerFinder.swift`. Test: `PointerFinderTests.swift`.

**Interfaces — Produces:** `PointerFinder.find(_ buf: CVPixelBuffer, rgb: (UInt8,UInt8,UInt8), tolerance: Int) -> CGPoint?` (normalized centroid of matching pixels, nil if fewer than 12 match). With it, frame responses set `caps.findPointer = true` and fill `pointer`.

- [ ] **Steps 1–5:** Test `testFindsGreenDotCentroid` and `testNilWhenAbsent`; see them fail; implement; see them pass; commit `feat(ios): pointer finder for relative-mode calibration`

---

## WAVE 1 — Lane D: Android app (`apps/android`; branch `lane/android`)

Gradle modules `:core` (pure Kotlin + JUnit; message codec, pairing, settle logic) and `:app` (minSdk 29, targetSdk 35). Foreground service type `mediaProjection`; `AccessibilityService` is read-only (no gestures dispatched; it only dumps the tree).

### Task D1: Pairing and app shell

**Files:** `apps/android/core/src/main/kotlin/pb/core/{PairingPayload.kt,Messages.kt}`, `apps/android/app/src/main/...` (MainActivity with QR scan via ML Kit Barcode, status, checklist). Test: `core/src/test/kotlin/pb/core/PairingPayloadTest.kt`, `MessagesTest.kt` (fixtures from `contracts/fixtures` copied by a Gradle task).

- [ ] **Steps 1–5:** Tests `parsesValidUri`, `rejectsHttpOrigin`, `messagesRoundTripFixtures`; `./gradlew :core:test` FAIL; implement (kotlinx.serialization); PASS; commit `feat(android): pairing and app shell`

### Task D2: MediaProjection frame server and clipboard

**Files:** `core/.../FrameStore.kt` (same settle semantics as I2), `app/.../CaptureService.kt` (MediaProjection → `ImageReader` RGBA → latest image), `app/.../HubClient.kt` (OkHttp WebSocket, backoff 1→30 s, `PhoneHello` with `caps.clipboard=true`), `app/.../FrameEncoder.kt` (Bitmap scale + JPEG; ≤ 512 KiB rule). Test: `FrameStoreTest.kt`.

- [ ] **Steps 1–5:** Tests `returnsImageArrivingDuringSettle`, `returnsLatestWhenNoNewImage`; `./gradlew :core:test` FAIL; implement (`clipboard_set` → `ClipboardManager.setPrimaryClip`, then ack); PASS; 👤 run S5 on device; commit `feat(android): on-demand frames and clipboard`

### Task D3: OCR and accessibility tree

**Files:** `app/.../OcrRunner.kt` (ML Kit Text Recognition v2, Latin), `app/.../TreeService.kt` (AccessibilityService; on request, flatten visible nodes with bounds into `A11yNode`, normalized by screen size, max 400 nodes), `core/.../Normalize.kt`. Test: `NormalizeTest.kt`.

- [ ] **Steps 1–5:** Tests `normalizesBoundsToUnitSquare`, `capsAt400Nodes`; FAIL; implement; PASS; commit `feat(android): OCR and accessibility tree in frames`

---

## WAVE 1 — Lane W: Web UI (`web/`; branch `lane/web`)

React 19 + Vite + React Router + TanStack Query, MSW handlers generated from `contracts` shapes, vitest + Testing Library, plus one Playwright smoke test. `vite build` outputs to `web/dist` (served by the Worker's assets binding).

### Task W1: Shell, rigs page, rig detail with live status

**Files:** `web/src/{main.tsx,api.ts,ws.ts,routes/Rigs.tsx,routes/Rig.tsx,components/StatusBadge.tsx}`, `web/src/mocks/handlers.ts`. Test: `web/test/rigs.test.tsx`.

**Interfaces — Consumes:** the routes and `RigStatus`/`StoredRunEvent` from contracts. **Produces:** `useRigSocket(rigId): { status: RigStatus | null; events: StoredRunEvent[] }`.

- [ ] **Steps 1–5:** Tests `lists rigs with online badges`, `add rig shows tokens and a QR of phonePairingUri exactly once`, `Stop button posts /stop and shows paused`, `snapshot button renders returned frame`; `pnpm --filter @esp-auto/web test` FAIL; implement; PASS; commit `feat(web): rigs and live status`

### Task W2: Task runner and run timeline

**Files:** `web/src/routes/{NewRun.tsx,Run.tsx}`, `web/src/components/{Timeline.tsx,FrameWithMarker.tsx}`. Test: `web/test/run.test.tsx`.

- [ ] **Steps 1–5:** Tests `submitting a prompt navigates to /runs/:id`, `timeline renders action, frame and agent_text events in seq order`, `tap actions draw a marker at normalized x,y on the following frame`, `done event shows outcome and summary`; FAIL; implement; PASS; commit `feat(web): task runner and run timeline`

### Task W3: Approvals

**Files:** `web/src/routes/Approvals.tsx`, `web/src/components/ApprovalCard.tsx` (frame + summary + Approve/Deny; buttons disabled after the first click). Test: `web/test/approvals.test.tsx`.

- [ ] **Steps 1–5:** Tests `pending approval appears live from the rig socket`, `approve posts once even on double click`, `expired approval shows expired and no buttons`; FAIL; implement; PASS; commit `feat(web): approvals`

### Task W4: Recipes

**Files:** `web/src/routes/{Recipes.tsx,Recipe.tsx}`, `web/src/components/{RecipeEditor.tsx,ScheduleForm.tsx}` (JSON editor validated live with `RecipeDraft`; version list with draft/active; promote; run with params; schedule cron; create webhook token shown once). Test: `web/test/recipes.test.tsx`.

- [ ] **Steps 1–5:** Tests `invalid JSON shows zod issue paths`, `promote moves a draft to active`, `agent-created drafts are labeled 'proposed by agent'`, `run dialog requires every declared param`; FAIL; implement; PASS; commit `feat(web): recipe editor, versions, schedules`

---

## WAVE 2 — Integration (after the lanes it names have merged)

Each task ends with its result appended to `docs/integration-log.md`.

### Task X1 👤: Bridge on real hardware (F + C)
- [ ] Deploy the cloud. Provision the bridge. From the web Rig page "command console", send every DeviceCommand type to each phone
- [ ] If S1 failed, run iOS rel calibration: home, move 1000 counts on X and Y, take a frame with `findPointer` (AssistiveTouch pointer set to green, smallest), compute `countsPerUnit`, send `set_rel_calibration`. Verify 10 taps land within 2%
- [ ] Unplug Wi-Fi during a 2 s long press: the phone shows no stuck touch, and the bridge reconnects within 30 s
- [ ] Confirm or correct each `SYSTEM_KEYS` entry; the Lead applies corrections through a contract change

### Task X2 👤: Phone apps on real hardware (I/D + C)
- [ ] Pair both apps with QR codes. Request 50 snapshots from the web UI. Check p50 latency < 800 ms, every JPEG ≤ 512 KiB, and OCR present
- [ ] Lock the phone mid-run: tools return `phone_offline` and the rig status shows the phone offline

### Task X3: Agent through simulators (C + A + R)
- [ ] Run `E2E=1` A5 against the deployed Worker with sims; then a recipe replay through `RecipeRunWorkflow` against sims; then an induced failure (sim frames missing the expected text) that triggers a repair run

### Task X4 👤: Acceptance on real phones (everything)
- [ ] iOS: (1) "Open Settings and tell me the iOS version" (2) "Run my Shortcut <user's shortcut>" uses the fast path (3) "Send an iMessage to myself saying test" triggers an approval, then sends after Approve
- [ ] Android: (1) "Open Settings → About phone and read the Android version" (2) "Set an alarm for 7:00" (3) "Send an SMS to myself saying test" with approval
- [ ] Pass = 3 of 3 tasks succeed on each platform in two consecutive attempts

### Task X5 👤: Record → replay → repair
- [ ] Save X4's task (3) as a recipe with param `text`. Replay it 5 times: all pass with **zero** LLM calls (check the container is not started)
- [ ] Break it (move the Messages app to another home screen page, or change the contact name). The replay fails at `expect` → repair run → draft v2 → promote in the UI → replay passes

---

## WAVE 3 — Hardening (parallel)

- **H1 Security review:** Access policy on `/api/*` only; `/internal/*` only accepts `INTERNAL_TOKEN`; container egress limited to `api.anthropic.com` and the Worker origin; token rotation endpoint `POST /api/rigs/:id/rotate`; webhook tokens are hashed; R2 frames are private with 30-day lifecycle deletion. Tests for each rule in `cloud/test/security.test.ts`.
- **H2 Resilience:** Scripted chaos run with sims (`--fail-rate 0.2`, random disconnects, DO restarts via deploy): no run hangs more than 2 minutes, and every run ends with a `done` event.
- **H3 Persistence and cost:** Implement the Agent SDK `SessionStore` adapter backed by `/internal/sessions/*` (R2) so repair runs survive container sleep. Record token usage per run (`usage` from the result message) as a `RunEvent` and show cost per run in the UI.
- **H4 Runbook and releases:** `docs/runbook.md` (provisioning, pairing, phone settings checklist, OTA release by uploading to R2 and sending the `ota` command, kill switch, known limits from the spikes).

---

## Lane Launch Briefs (paste one per parallel session)

Every brief: *"Work in your own worktree on branch `lane/<x>`. Read `docs/superpowers/specs/2026-11-11-phone-hid-agent-design.md` and this plan's Global Constraints, Review Focus, Parallel Execution Map and your lane's tasks. Write only to the paths your lane owns. Use contracts from `@esp-auto/contracts` as they are; request changes in `docs/contract-changes.md`. Merge each task to `main` when its tests pass. Stop and ask at 👤 steps."*

| Lane | Start condition | Done when |
|---|---|---|
| F Firmware | Wave 0 merged | F1–F5 merged; S1 and S4 results recorded |
| C Cloud core | Wave 0 merged | C1–C5 merged; sims drive a command and a frame through `wrangler dev` |
| R Actions+Recipes | Wave 0 merged (R3 also needs A3) | R1–R3 merged |
| A Agent | Wave 0 merged (A2 also needs R1) | A1–A5 merged; S2 recorded; simulator E2E passes |
| I iOS | Wave 0 merged; 👤 Apple team ID | I1–I3 merged (I4 if S1 failed); S3 recorded |
| D Android | Wave 0 merged | D1–D3 merged; S5 recorded |
| W Web | Wave 0 merged | W1–W4 merged; `pnpm --filter @esp-auto/web build` outputs `web/dist` |
