# Decisions: phones first, Clicker as an accessory (2026-11-14)

Brief: `docs/prompts/2026-11-14-clarity-overhaul.md`. The owner was away; every choice below is the least-friction
option, recorded so it can be reviewed. Later sections (D-xx) are appended by the lead as the run goes.

## 1. The model

| Product word | What it is | Code / data |
|---|---|---|
| **Phone** | A phone linked to the account. Has its own token. Shows its screen to the AI. | D1 `phones` row; `RigStatus.phones[]`; `PhoneSummary` |
| **Clicker** | The ESP32-S3 board that taps and types over Bluetooth. An accessory of a phone. | D1 `rigs` row (unchanged table; `rigs.id` = the id the firmware knows as `rigId`); `ClickerSummary` |
| **Attach Clicker** | Give a phone a Clicker: server link (`phones.clicker_id`) + Bluetooth bond. | `POST /api/phones/:id/attach`, `POST /app/attach`, `POST /app/clickers` |
| **Use it here** | Make this phone the one its Clicker serves now. | `rigs.active_phone_id`; `POST /api/phones/:id/use-clicker`, `POST /app/use-clicker` |
| **Detach** | Remove the Clicker from a phone (server only; the bond stays on the Clicker). | `POST /api/phones/:id/detach`, `POST /app/detach` |
| **Task** | One thing the AI does on a phone. | D1 `runs` (`kind = agent`) |
| **Routine** | A saved task that replays (by hand, schedule or webhook). | D1 `recipes`, `recipe_versions`, `schedules` |
| **AI** | The Agent SDK runner on the Mac. | `agent/`, `AgentRunner` DO |
| *(internal)* hub | One `DeviceHub` Durable Object: a Clicker plus every phone attached to it, or one phone with no Clicker. | DO name = `rigs.id` for a Clicker hub, `phone:<phoneId>` for a phone-only hub |

Rules:

- A phone has at most one Clicker (`phones.clicker_id`, nullable).
- A Clicker can be attached to several phones and serves one at a time (`rigs.active_phone_id`). The others show
  "Clicker on <phone> · Use it here".
- A phone without an attached, active Clicker refuses tasks (`409 needs_clicker`, "Attach a Clicker so the AI can work on
  this phone").
- A phone without a Clicker still has a hub (`phone:<id>`), so its screen, live view and setup progress work before any
  Clicker exists.

## 2. Data design (additive migration `0004_phones_first.sql`)

New table `phones` (the phone's own identity; replaces `rig_phones` for reads and writes):

```sql
CREATE TABLE phones (
  id TEXT PRIMARY KEY,                 -- "ph_<ULID>" for new phones; backfilled rows keep their rig_phones id
  name TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('ios','android')),
  token_hash TEXT NOT NULL,            -- sha256(phoneToken), hex
  clicker_id TEXT,                     -- rigs.id of the attached Clicker, NULL = no Clicker
  attach_state TEXT,                   -- NULL | 'pending' (server linked, Bluetooth not finished) | 'attached'
  setup_json TEXT NOT NULL DEFAULT '{}', -- SetupProgress: { [step]: { state, detail?, at } }
  created_at INTEGER NOT NULL,
  last_seen INTEGER
);
CREATE UNIQUE INDEX phones_token ON phones (token_hash);
CREATE INDEX phones_clicker ON phones (clicker_id);
```

Columns added (all nullable, nothing dropped):

- `rigs.clicker_name` (e.g. "Clicker F429", from the hello), `rigs.fw` (last hello fw), `rigs.hw_json` (detected
  screen/LED). `rigs.active_phone_id` already exists.
- `runs.phone_id`, `runs.phone_name` (name snapshot so History stays readable after a phone is deleted).
- `recipes.phone_id` (default phone for a routine; nullable).
- `schedules.phone_id`. A schedule whose `phone_id` is NULL or points at a missing phone is **paused** ("needs a
  phone"); the cron skips it and `RecipeSchedule.needsPhone` is true. Existing schedules are backfilled from
  `rigs.active_phone_id` of their `rig_id`.

Backfill: every `rig_phones` row becomes a `phones` row with the same id, name, platform, token hash, `clicker_id =
rig_id`, `attach_state = 'attached'`. So phones that are paired today keep working with the new server; `runs.phone_id`
is backfilled from the rig's active phone.

`rig_phones` and `rigs.phone_token_hash`, `rigs.platform`, `rigs.name` stay (old Worker can still run after a
rollback) but the new code never reads them for auth. `rigs.platform` is still kept equal to the active phone's
platform (the old code and the recipes' platform check use it).

**Token → phone lookup.** `/app/*` and `/ws/phone` authenticate with `Authorization: Bearer <phoneToken>` only:
`SELECT … FROM phones WHERE token_hash = sha256(token)` (unique index). `X-Rig-Id` and `?rig=` from older apps are
ignored. The phone → hub resolution is `clicker_id ?? "phone:" + id`, done per request, so attaching, moving or
detaching a phone is a server-side change and **the app never re-pairs**. When a phone changes hub, the old hub closes
its phone socket with **4005 "moved"** and its UI sockets for that phone with 4005; the app (and the website) reconnect
with the same token and land on the new hub.

**Clicker credentials** stay in `rigs.bridge_token_hash`; the reset never touches `rigs`. A Clicker with no attached
phone is "Clicker · not attached" and stays online.

**Reset ("clear phones")**: `cloud/scripts/clear-phones.sql` deletes `phones` and `rig_phones` rows, sets
`rigs.active_phone_id = NULL`, sets `schedules.phone_id = NULL` (they pause, "needs a phone"); `runs`, `run_events`,
`recipes`, `recipe_versions`, `schedules`, `approvals` and `rigs` are untouched.

## 3. Firmware facts and gating

- Current firmware `0.2.0`. **It already puts the setup service UUID in the scan response in every mode**
  (`firmware/src/main.cpp` sets `hid.scanResponseUuid` unconditionally; `BleHid::begin` adds it for touch and
  abs_mouse alike, F-27). Fix 5(c) therefore keeps that and makes it explicit and tested (and the BLE name changes,
  see below); AccessorySetupKit scans actively, so the scan response is enough.
- New firmware: **`0.3.0`**. `contracts/src/device.ts` exports `CLICKER_FEATURES_FW = "0.3.0"` and `fwAtLeast()`.
  Features gated on `fw ≥ 0.3.0`: `select_phone` (same-kind switching), setup `claim`, the `ui` display command,
  `set_hw`, in-app iPhone attach (AccessorySetupKit). Older firmware: Android ↔ iPhone switching with `set_mode`
  (today's path), guided Settings pairing on iPhone, no `ui` command sent.
- Older firmware with an unknown `op`: `Command.cpp` acks `bad_command` (F-10) and does nothing else, so an unknown op
  is safe; the server still never sends new ops to old firmware.
- BLE name changes from `PhoneBridge-XXXX-<M>` to **`Clicker-XXXX-<M>`** in 0.3.0 so Bluetooth settings match the UI
  word ("tap the Clicker ending in -A"). Bonds are by address, so existing bonds survive; the phone may show the new
  name only after re-pairing (the reset re-attaches anyway).

## 4. Flows (exact taps)

### 4.1 Add phone (computer)

1. Computer: **Add phone** (sidebar top, or the empty-state button) → a sheet shows a QR + "Scan with the phone's
   camera". The sheet listens live; each setup step ticks as the phone reports it.
2. **Android (iQOO)**: camera → tap the link banner → PhoneBridge opens (App Link) and links at once (no confirm,
   own origin). Without the app installed: `/pair` explains how to get it.
   - PhoneBridge: **Let the AI see the screen** → accessibility settings → PhoneBridge → On → back. (Screenshots come
     from the accessibility service.) Reported as `screen`, then `permissions` (notifications).
3. **iPhone**: camera → Safari `/pair` → **Open in PhoneBridge** (`phonebridge://pair?u&p&t`) → links at once (own
   origin, no confirm).
   - **Show screen to the AI** → broadcast picker → Start Broadcast (`screen`).
   - AssistiveTouch: **Open Settings** → Accessibility → Touch → AssistiveTouch → On; recommended: turn off "Always Show
     Menu" (`permissions`).
4. Computer: the phone appears in the sidebar as "No Clicker" with "Attach a Clicker so the AI can tap".

### 4.2 Attach Clicker from the phone

PhoneBridge → **Attach Clicker**:

- **Android**: in-app BLE scan for the setup service → auto-pick the strongest (`clicker_found`) → connect → system
  bond prompt "Pair" (`clicker_connected`) → app sends `claim {phoneId}` (fw ≥ 0.3.0).
  - Clicker already online in the account (its `SetupStatus.rigId` is a Clicker of this account and `server` is
    online): `POST /app/attach {clickerId}` → done, no Wi-Fi.
  - Brand-new Clicker: `POST /app/clickers` → `{clickerId, bridgeToken}` → Wi-Fi sheet (current network preselected,
    password only) → `set_wifi` (`clicker_wifi`) → `set_server` → wait for `online` (`clicker_online`).
  - Automatic test tap (`test_tap`) → `ready`.
- **iPhone, Clicker fw ≥ 0.3.0, iOS 18.4+**: AccessorySetupKit sheet (`.bluetoothHID`, setup service UUID) → tap the
  Clicker → Connect. Then the same claim / attach / Wi-Fi steps over CoreBluetooth.
- **iPhone otherwise**: a guided step: "Open Settings → Bluetooth → tap **Clicker-XXXX-A**" (the app first asks the
  server to switch the Clicker to this iPhone, so it advertises the mouse identity). "Clicker connected" comes from
  `/app/status` (`clickerConnected`), because iOS hides HID devices from CoreBluetooth. Wi-Fi for a brand-new Clicker
  needs the setup service; on iPhone with old firmware a brand-new Clicker is set up from an Android phone or over USB
  (known gap, stated in the UI: "Set up this Clicker's Wi-Fi from an Android phone, or update it").

### 4.3 Attach Clicker from the computer

Select the phone → right panel (or composer banner) **Attach Clicker** → pick the Clicker (list of the account's
Clickers with their state) → `POST /api/phones/:id/attach {clickerId}` → the phone's `attach_state = pending`, and
the Clicker switches to it. The phone (PhoneBridge open or notified via its socket status) shows one prompt: "Finish
attaching the Clicker" → Android: bond prompt; iPhone: Settings → Bluetooth step. When the phone reports
`clicker_connected` or the hub sees `clickerConnected`, `attach_state = attached`.

### 4.4 Use it here

Phone B shows "Clicker on <A> · **Use it here**". Tap → `POST /app/use-clicker` (or from the computer
`POST /api/phones/:id/use-clicker`). Different kinds (Android ↔ iPhone): `set_mode` (today's firmware). Same kind on
fw ≥ 0.3.0: `select_phone {phoneId}`. Same kind on older firmware: 409 "Update the Clicker to 0.3.0 to switch between two
iPhones (or two Android phones)".

### 4.5 Give a task

Computer: pick a phone in the sidebar → type in the composer ("Tell the AI what to do on iQOO") → ⌘Enter. The task
appears as my message; the AI's working bubble streams steps and screenshots with taps marked; **Stop** while working.

## 5. Wireframes

### 5.1 Computer (1440 px)

```
┌──────────────────────┬──────────────────────────────────────────────┬────────────────────────┐
│ esp-auto     [+ Add phone] │ iQOO ● online · Clicker ✓            [⌘K] [▣] │ Live screen            │
│ ┌──┐ iQOO      ⌁✓  ● │──────────────────────────────────────────────│ ┌────────────┐         │
│ │▒▒│ Sent the photo… 2│              ┌──────────────────────────┐    │ │            │         │
│ └──┘                 │              │ Send the latest photo to │ me │ │  (frame)   │         │
│ ┌──┐ iPhone    ⌁↔    │              │ Mum on WhatsApp          │    │ │            │         │
│ │▒▒│ Clicker on iQOO │              └──────────────────────────┘    │ └────────────┘         │
│ └──┘                 │ ┌ AI ───────────────────────────────┐        │ Clicker                │
│                      │ │ ● Working… step 4                 │        │ Clicker F429 · ready   │
│                      │ │  ✓ Opened WhatsApp                │        │ [Use it here] [Detach] │
│                      │ │  ✓ Tapped "Mum"   [screenshot •]  │        │ ▸ Details              │
│                      │ └───────────────────────────────────┘        │                        │
│                      │   ── Clicker attached · 10:42 ──             │                        │
│ Routines             │──────────────────────────────────────────────│                        │
│ History              │ [chip][chip][chip]                           │                        │
│ Settings             │ ┌ Tell the AI what to do on iQOO ─────┐[Send]│                        │
└──────────────────────┴──────────────────────────────────────────────┴────────────────────────┘
```

First run: the middle shows one card, "Add your first phone" **[Add phone]**. After the first phone: a banner over the
composer "Attach a Clicker so the AI can tap" **[Attach Clicker]**.

390 px: the sidebar is the home list; selecting a phone pushes the conversation; the right panel becomes a sheet.

### 5.2 Android PhoneBridge (compact)

```
┌───────────────────────────┐
│ PhoneBridge               │
│ ┌ This phone ───────────┐ │
│ │ ✓ Linked to esp-auto  │ │
│ │ ✓ AI can see the screen│ │
│ └───────────────────────┘ │
│ ┌ Clicker ──────────────┐ │
│ │ ⌁ Attached · connected│ │   or "Clicker on iPhone  [Use it here]"
│ │                       │ │   or "No Clicker  [Attach Clicker]"
│ └───────────────────────┘ │
│ ┌ AI is doing ──────────┐ │
│ │ ● Step 4 · Tapped Mum │ │
│ └───────────────────────┘ │
│ ▸ Details                 │
└───────────────────────────┘
```

### 5.3 iPhone PhoneBridge (compact; sheets for setup steps)

```
┌───────────────────────────┐
│  ( Dynamic Island )       │
│ PhoneBridge               │
│ This phone                │
│  ✓ Linked                 │
│  ● Show screen to the AI  │ → broadcast picker
│ Clicker                   │
│  Clicker on iQOO          │
│  [ Use it here ]          │
│ What the AI is doing      │
│  Idle                     │
│ ▸ Details                 │
└───────────────────────────┘
```

Large layouts (tablet / foldable unfolded): two columns, status left, AI activity right.

## 6. Other choices

- **D-1 Theme names.** "Bench" (computer) and "Board" (phones) are retired: "board" is now a banned UI word, and two
  names for one look add nothing. One unified neobrutalist system named **"Neo"**, one set of tokens for web, Android
  and iOS.
- **D-2 Firmware lanes.** The brief splits firmware (a)(b)+display (opus) and (c) (sonnet) but also says lanes run in
  parallel only on disjoint directories. Both live in `firmware/`, so (c) runs after the opus lane, in the same phase.
- **D-3 Pairing link.** `https://<origin>/pair#p=<phoneId>&t=<token>` and `phonebridge://pair?u=<origin>&p=<phoneId>&t=<token>`.
  The old `r=` form is still accepted by both apps and `/pair` (the server resolves by token, so `r` is ignored).
- **D-4 Hub for a phone without a Clicker** is a `DeviceHub` named `phone:<phoneId>`; it has no bridge, so commands
  fail `bridge_offline` and runs are refused before they start with `needs_clicker`.
- **D-5 Legacy routes.** `/api/rigs*` routes stay (the old web build and tests use them), implemented on top of the new
  tables. New web code uses `/api/phones*` and `/api/clickers` only.
- **D-6 Desktop app.** No Electron/Tauri. Settings shows "Desktop app coming soon".
- **D-7 AI side (agent lane).** `needs_clicker` is never retried: the run ends at once with "The Clicker isn't attached
  to this phone any more. Attach it and try again." `bridge_offline` keeps the ~45 s reconnect ride-out, then the runner
  ends the run with "The Clicker is offline … Check that it is plugged in and on Wi-Fi, then try again." The runner allows
  one run per phone and one per hub (an older Worker's start without phoneId counts its hub as the phone). A hub status
  that names a different active phone is ignored for that run.
- **D-8 `needs_clicker` in core.** `packages/core` reports it as `ActionError` `bridge_offline` with `needsClicker: true`.
  The lane asked for a new `ActionError` value; declined for now (it would touch recipe events, web and both apps for
  no user-visible gain, since the run ends with the plain-English summary either way).
- **D-9 Cloud lane rulings.**
  - Deleting a phone closes its sockets with 4004 (removed; its token is dead). Attach, move and detach use 4005 (moved).
  - When the phone a Clicker serves is deleted, detached or moved away, the Clicker serves no phone ("not attached"); it
    never switches to another phone by itself, so nothing changes mode unexpectedly.
  - Attach (from `/api`, `/app` or `/internal`) skips the same-kind 409 and the "hasn't connected yet" check and always
    makes the phone the one the Clicker serves, with attach "pending". Re-attaching the same Clicker keeps "attached".
  - A phone the Clicker serves can take tasks while its attach is still pending. `needs_clicker` also covers "the Clicker
    is on another phone" ("Tap Use it here on <name> first").
  - A Clicker that never said hello counts as fw < 0.3.0. `select_phone`/`ui`/`set_hw` sent by hand to older firmware get
    422 `unsupported_on_platform`.
  - `ui` goes outside the command queue and rate limit; its ack is only logged. A cancelled task shows as idle.
  - New code never writes `rig_phones`; legacy `/api/rigs*` routes create `phones` rows. Phones added after the migration
    survive a code rollback only through the D1 backup.
  - Each hub reloads its phones from D1 at least every 30 s and closes sockets of phones that are gone (4005); that is how
    the reset reaches live hubs.
  - Clicker name: hello `Clicker-F429` → "Clicker F429"; without a name, "Clicker" + the MAC's last 4 hex digits.
  - A webhook without a phone uses the schedule's phone, then the routine's default phone, then the only phone of that
    kind. Schedules on a phone without a Clicker are kept; each run is skipped with `needs_clicker`.
  - Migration 0004 also adds index `runs_phone_started` (additive).
- **D-10 Clicker hardware (from the 01Space schematic).** ESP32-S3FN4R2 (4 MB flash / 2 MB PSRAM → `s3_4mb`). Screen:
  SSD1315 (SSD1306-compatible) 72×40 at 0x3C on **SDA 41 / SCL 40** (neither candidate pair in the brief). There **is** a
  controllable WS2812B-1515 RGB LED on **GPIO39**, so the full LED language is implemented (external WS2812 on GPIO16 via
  `set_hw` still supported). LED colours: blue #2563EB, amber #F2B632, green #2BD576, cyan #22D3EE, red #FF5A5F, purple
  #A855F7 (LEDGER F-42; added to `design/tokens.json` in Phase 2).
- **D-11 B button.** Short = wake + status card; 3 s hold = attach mode for 120 s; the "erase Wi-Fi and server settings"
  hold moved from 5 s to **10 s** (with an on-screen countdown) so it can't fire right after a 3 s attach press.
- **D-12 `select_phone.keep`** (firmware lane request, accepted): the server sends every phone id attached to the
  Clicker; the Clicker forgets bond records for other ids, so a handset re-added after "clear phones" (new id, pairing
  only in Settings) isn't held by its deleted id. Bluetooth filtering relies on bond-key address resolution, unverified on
  real phones, so advertising alternates 20 s filtered / 8 s open until the selected phone is seen getting through
  (other phones are still dropped): worst case a slower reconnect, never a locked-out phone.
- **D-13 Android PhoneBridge (lane rulings).** Display font Archivo Black via Google downloadable fonts (the variable
  Archivo can't be width-set that way). The Wi-Fi password form sits inside the attach step list, not a dialog (on the
  iQOO the keyboard typed nothing inside a Compose dialog window). The fake Clicker/server debug simulators are removed
  (no mock-only paths). `claim` rejection ATT 0x13 is ignored on any firmware, other rejections only below 0.3.0. A
  Clicker the server doesn't know (`/app/attach` not_found) is set up as brand-new; its new server settings are kept for
  retries so it's never created twice. If the Clicker hasn't connected 20 s after attach, the app bonds its `-T` identity
  once, then waits up to 90 s before the test tap fails. 4004 or a 401/403 unlinks the phone ("This phone was removed.
  Scan a new code to link it again."). Portrait lock removed (large two-column layout); predictive back on. App 0.3.0
  (versionCode 2).
- **D-14 Web (lane rulings).** Stop calls `/stop` (pauses the phone's Clicker); the next task resumes it first and says
  "Your next task carries on". Cancelling Add phone before the scan deletes the half-added phone (its link can't be shown
  again). Add phone has a name field. A ready phone's setup steps collapse into one "Setup done" message. Clicker system
  messages come from diffing the phone list and are kept per browser window. Unread = tasks finished since you last
  opened that phone (from the 50 newest). Sidebar mini screens snapshot at most every 15 s while visible; the live screen
  every 3 s while the panel is open. Browsers own ⌘N, so New task is also in ⌘K. IDs appear only in URLs, never in page
  text (tested). Known API gaps (later): per-phone filter on the UI socket (the web dedupes), a latest-frame route, a
  server-side unread state, PhoneBridge version in PhoneSummary, a cancel-only Stop.
- **D-15 Git history note.** The web lane's staged deletions of the old rig pages were swept into the Android commit
  `b900294`. The tree is right; only the commit grouping is off. Not rewritten (no destructive git in this run).
- **D-16 iPhone PhoneBridge (lane rulings).** AccessorySetupKit filters on the setup service UUID only (no name filter),
  so a brand-new 0.2.0 Clicker (UUID in its scan response) is still found and can get Wi-Fi. A Clicker already attached is
  switched to this iPhone's mouse identity first, then picked; a Clicker picked in touch mode is picked a second time
  once it restarts as a mouse, falling back to the Settings step. Picker timeout 30 s on iOS 26+ (`discoveryTimeout`),
  iOS's own on 18.4–25. The Settings-step name follows fw: `Clicker-F429-A` on 0.3.0, `PhoneBridge-F429-A` on older;
  "connected" only from `/app/status`. A never-online Clicker on old fw or iOS < 18.4 gets "Set up this Clicker's Wi-Fi
  from an Android phone, or update it". Test tap lands on a full-screen target at (0.5, 0.5); otherwise "Try the tap
  again" / "Skip the test". 401 = removed (same as 4004). An old `r=` link learns its phone id from `you`. Wi-Fi isn't
  preselected on iPhone in this build (no Wi-Fi Information entitlement in the NoLinks profile, no location prompt):
  the Clicker's scan list, strongest first. Home opens "Finish attaching" once per Clicker when the computer left the
  attach pending. Known API gaps: no `/app` route to list the account's Clickers; no setup command to change the
  Clicker's mode.
- **D-17 Findable while connected (fw 0.3.1, during the owner's test).** At most two links: the phone the Clicker serves
  plus one setup-only link. Advertising runs unfiltered while one phone is connected and stops at two. A link from a
  phone no known phone owns becomes setup-only (setup service and `claim`, no taps) for 120 s; `select_phone` for it
  promotes it and drops the old phone. A link from a known but unselected phone is still dropped. Server gating stays at
  0.3.0 (0.3.1 only changes Clicker-side behaviour). LEDGER F-47.
- **D-18 Filter sync after phones leave (Worker `79925815`, during the owner's test).** The server sends
  `select_phone(null)` when no phone is served and `keep` whenever the Clicker remembers phones that are gone, after
  every roster reload. Found live: after the reset the Clicker kept "only the deleted iPhone" and dropped the iQOO.
