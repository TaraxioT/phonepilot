# Execution brief: phones first, Clicker as an accessory, app-like UI

You lead esp-auto (`/Users/george/esp-auto`, branch `main`). The owner is away. **Build everything optimistically and
don't stop to ask.** Pick the least-friction option, record it in `docs/decisions/2026-11-14-phones-first.md`, and keep
going. The owner tests on devices when back, so don't block on device testing; leave them a test script.

## Definition of done (the run is not finished until all of this is true)

- **Everything in this brief is written for real.** No stubs, no TODOs, no "left for later", no mock-only paths in
  production code. If a feature can't work on current hardware (firmware-gated), the gating and the fallback UI are
  written instead, in full. Before Phase 5, grep the diff for `TODO|FIXME|stub|not implemented|placeholder` and resolve
  every hit.
- **Everything is tested automatically:**
  - unit and integration tests for every new route, migration, state machine and UI flow;
  - every suite green: typecheck, every JS package, Android `:core:test` + `assembleDebug`, iOS `swift test` +
    simulator build, firmware native tests + build, plus the rendered Clicker screen PNGs reviewed;
  - the web onboarding simulator clicked through end to end in the Claude browser pane.
- **Everything is deployed and verified live:**
  - D1 migrated, Worker deployed, runner rebuilt and restarted, phone apps installed on the iQOO and the iPhone (when
    reachable).
  - **Live smoke tests** against `https://esp-auto.mathew.workers.dev`, using the internal bearer and a throwaway phone
    that is created and then deleted:
    - add phone → pairing link works;
    - `/app/status` with the phone token, including `you`;
    - `/app/setup-progress` shows up in RigStatus;
    - attach / use-it-here / detach routes;
    - runs refuse a phone without a Clicker;
    - `/pair` and `/.well-known/*` are public;
    - `/api/*` without auth is refused.
  - Record every smoke result in `docs/TESTING-2026-11-14.md`.
- **Then stop and wait.** Once the phones are cleared and everything above holds, make no further changes. The final
  state is **"ready for the owner's manual test"**. Commit, write the test script, and end the run with the summary.
  Don't start onboarding on the devices yourself, and don't keep iterating after the summary.

## The product model (this is the point of the whole brief)

- **Your account has Phones.** Adding phones is the first thing anyone does (from the computer, by QR).
- **The AI does tasks on a phone.** You tell the AI what to do; the phone is where it happens.
- **The Clicker is an accessory you attach to a phone**, like a keyboard. It's the ESP32 board that taps and types over
  Bluetooth: the AI's tool, not a destination.
  - **A phone has at most one Clicker.**
  - **One Clicker can be attached to several phones** and serves one at a time. The others show "Clicker on <phone> ·
    Use it here".
  - A phone without a Clicker can't take tasks. Its composer says "Attach a Clicker so the AI can work on this phone",
    with the action.
  - The Clicker pairs with the **phone** over Bluetooth, never with the website or a computer.
- **The website is "esp-auto" for your computer.** Design and position it as a desktop app (messaging-app layout,
  below). **Do not build Electron/Tauri now.** Settings says "Desktop app coming soon".
- **PhoneBridge** is the phone companion. It links the phone, attaches the Clicker, gets permissions, and lets the AI
  see the screen.

**UI words:**
- **AI**, **Phone**, **Clicker**, **Task**, **Routine**.
- **Add phone** = link a phone to your account. **Attach Clicker** = Bluetooth between the Clicker and a phone.
- **Never** show rig, device, board, bridge, hub, runner, token, pointer mode, touch/abs_mouse or IDs. Short, plain,
  active voice; errors say what happened and what to do.

## Flows (fewest taps; the computer shows every step live)

1. **Add phone** (computer): **Add phone** → QR → scan with the phone's camera → PhoneBridge opens, linked.
   - Make the screen visible to the AI:
     - **Android:** the accessibility service, which also takes screenshots.
     - **iPhone:** the broadcast picker, plus AssistiveTouch, needed for the Clicker. Recommend turning off "Always
       Show Menu" so the round button stays hidden.
   - The phone appears on the computer as "No Clicker".
   - **iPhone reality:** this build can't open universal links (no Associated Domains without an Xcode account). The
     camera opens Safari `/pair` → **Open in PhoneBridge**. Links whose origin is our own server link **without** a
     confirm dialog, even via `phonebridge://`: only our server can mint valid tokens, so a hostile page gains nothing.
2. **Attach Clicker**, from whichever side is easier:
   - **From the phone:** PhoneBridge → **Attach Clicker** → Bluetooth.
     - **Android:** in-app scan, auto-pick, system bond prompt.
     - **iPhone:** an AccessorySetupKit sheet (iOS 18.4+, `.bluetoothHID`, discover the Clicker's setup service) when
       the Clicker supports it. Otherwise a guided Settings → Bluetooth step ("tap the Clicker ending in -A").
     - A Clicker that's already online in the account needs Bluetooth only. A brand-new one also gets Wi-Fi (current
       network preselected, password only).
     - Automatic test tap. Done.
   - **From the computer:** select the phone → **Attach Clicker** → pick the Clicker. The phone shows one prompt to
     finish the Bluetooth link.
   - **Use it here** moves the Clicker to that phone.
3. **Give a task:** pick a phone, message the AI, watch it work.

## Fixes that must hold (from review)

1. **Phones have their own identity.**
   - A phone's token identifies the **phone**, not a rig. The app connects and calls `/app/*` with only its token; the
     server resolves the phone → its current hub. Index token hashes for lookup.
   - Attaching, moving or detaching a phone is a server-side change; **the app never re-pairs**.
   - New pairing links: `https://<origin>/pair#p=<phoneId>&t=<token>`, plus `phonebridge://pair?u=…&p=…&t=…`. Keep
     accepting the old `r=` form.
2. **The reset clears phones only.**
   - Keep each Clicker's server credentials, so the existing Clicker stays online as "Clicker · not attached". Attaching
     it later is Bluetooth only, with no Wi-Fi re-setup.
   - Keep all tasks: `runs`, `run_events`, `recipes`, `recipe_versions`, `schedules`. Name snapshots keep history
     readable. Schedules whose phone is gone pause and show "needs a phone".
3. **Safe, reversible rollout.**
   - **Before any change:** `git tag pre-phones-first`;
     `wrangler d1 export esp-auto --remote --output docs/backups/<date>.sql` (gitignored); and `docs/ROLLBACK.md` with
     exact restore + redeploy commands (`wrangler rollback`, `wrangler d1 execute --file`).
   - **Additive migrations only**: new tables/columns, no drops. The new code must run on the old data.
   - **Deploy order:** no live run → migrate → deploy → smoke-test the live Worker. Add a throwaway phone via the API,
     check `/app/status` with its token, delete it.
   - **Only if the smoke test passes**, run the phone-clearing script **as the last step**. If it fails: `wrangler
     rollback`, skip the clear, and record it.
4. **Switching between the iQOO (Android) and the iPhone uses today's firmware.** The existing `set_mode` switch changes
   the Clicker's mode and Bluetooth identity (touch `-T` / mouse `-A`). This already works on the live system. Keep it.
5. **Firmware change: included, flashed in this run, version-gated.**
   - **The change** (`firmware/`):
     - (a) A phone attaching over the setup service sends its phone id; the Clicker records which bond (identity
       address) belongs to which phone.
     - (b) A new hub command picks the active phone. The Clicker drops other connections and only accepts that phone's
       bond (whitelist / filtered advertising), so two **same-kind** phones can share it.
     - (c) The setup service is advertised in **every** mode, so AccessorySetupKit can find it on iPhone.
     - Bump the firmware version and add native tests.
   - **Server gating:** read the Clicker's `fw` from its hello. Same-kind switching and in-app iPhone attach are
     offered **only** when `fw` ≥ the new version. Otherwise the UI offers what works today (Android ↔ iPhone switching;
     guided Settings pairing on iPhone) and says "Update the Clicker to …" only where relevant.
   - **Flash it in this run** (the owner approves flashing), after the server is deployed and before the live smoke
     tests, so the new firmware is verified live too.
     - **USB first:** if the Clicker is plugged into this Mac (`ls /dev/cu.usbmodem*`), use PlatformIO with the
       `s3_4mb` env. Flash the **app only** (`write-flash 0x10000`) after checking that `otadata` selects app0, so NVS
       (Bluetooth bonds, Wi-Fi, server token) survives. See `firmware/LEDGER.md` F-34; keep DTR/RTS low when opening
       the console.
     - **Otherwise over the air** with the existing, proven path (`firmware/LEDGER.md` F-23/F-25, already used for fw
       0.1.1):
       - host the built binary where the Clicker can fetch it over HTTPS (e.g. R2/static asset);
       - send the hub's `ota` command with its sha256, only when no run is live;
       - watch the `ota_progress` events;
       - confirm the new `fw` in the next bridge hello.
       - A bad download or hash mismatch leaves the running firmware in place.
     - If the new firmware doesn't come back online within 3 minutes, record it in the test script with the USB
       recovery command. Leave the server's version gating on, so the system keeps working on the old firmware.
6. **The AI side has its own lane** (`agent/`, `packages/core/`):
   - `StartAgentRun` and the runner start runs **by phone**;
   - runs, recipes and schedules get `phone_id` columns, next to the existing ones;
   - recipe replays resolve phone → hub;
   - a phone without an attached, active Clicker refuses tasks with a clear message;
   - the AI's tools are otherwise unchanged.

## The Clicker's own screen and lights (OLED + LEDs)

The Clicker is a **01Space ESP32-S3-0.42OLED** board
([product](https://probots.co.in/esp32-s3-with-0-42-inch-oled-development-board.html),
[maker repo](https://github.com/01Space/ESP32-S3-0.42OLED) with schematic). Read the schematic in that repo
first: it is the source of truth for pins.

**Hardware:**
- **Screen:** a 0.42″ SSD1306, **72×40 px**, I2C address 0x3C; U8g2 `U8G2_SSD1306_72X40_ER_F_HW_I2C`.
- **Screen pins:** sources disagree. A seller says SDA 8 / SCL 9; a forum post that read the factory MicroPython says
  SDA 48 / SCL 47.
- **Buttons:** R (reset) and B (boot, GPIO0).
- **LED:** no addressable RGB LED is listed. Confirm from the schematic; the charge LED is not controllable.
- **Flash:** probably the 4 MB-class module; use the existing `s3_4mb` PlatformIO env if so.

Today the firmware has **no display or LED code**.

- **Detect, don't guess:**
  - Use the schematic's pins.
  - If unclear, scan I2C for 0x3C/0x3D on the candidate pairs: 8/9, 48/47, 41/42, 5/6, 17/18.
  - Store what's found in NVS, override it with a `set_hw` hub command, and report the detected hardware in the
    bridge hello.
  - With no screen found, everything else works unchanged.
- **Never interfere with tapping:** rendering runs in its own low-priority FreeRTOS task with I2C at 400 kHz. HID
  timing and the executor always win.
- **Designed for 72×40.** The screen is tiny, so **icon-first, one idea per screen**:
  - Text is a single line in a ≥ 14–16 px font, about 6–8 characters at most. Longer names scroll as a smooth
    marquee. Never use 5×7-style tiny text.
  - Big custom glyphs (16–24 px) carry meaning: Bluetooth, Wi-Fi, cloud, phone, ✓, ✗, ↔.
  - States:
    - **starting:** logo wipe;
    - **not set up:** big Bluetooth glyph pulsing, plus "PAIR";
    - **connecting:** Wi-Fi glyph with filling arcs;
    - **attaching:** phone glyph + the phone's name scrolling;
    - **ready:** the phone's name + a small row of status dots;
    - **AI working:** a tap-echo scene (below) + a step count;
    - **done** ✓ / **failed** ✗: a stamp animation;
    - **switching:** "→ iPhone" slide;
    - **updating:** a progress bar;
    - **error:** a glyph + one short word.
- **Clever effects** (≤ 30 fps, never at the expense of legibility):
  - slide and wipe transitions;
  - a **live tap echo**: a tiny phone outline (~18×34 px) on the left, with a ripple at the exact spot of each tap
    (the Clicker knows the coordinates); swipes drawn as a streak; typing as a caret filling a bar;
  - inverse-video flashes for done or failed;
  - burn-in care: dim after 60 s idle, 1-px shift, sleep after 5 min, wake on any event.
- **The B button** (GPIO0) as a user button at runtime:
  - short press: wake the screen and show the status card (phone, Wi-Fi, server);
  - long press (3 s): "Attach mode", i.e. advertise for a new phone and show "PAIR".
  - Debounce it, and never trigger download mode at runtime.
- **LEDs:**
  - If the schematic shows a controllable LED (or RGB), implement the LED language below.
  - Otherwise make it a no-op, plus optional support for an external WS2812 on a free pin (GPIO16) set via `set_hw`.
    The screen then carries everything.
  - LED language, matching the UI colours (add the mapping to `design/tokens.json`):
    - slow breathing blue: waiting to be attached;
    - amber pulse: connecting;
    - dim green: ready;
    - cyan flash per tap or keystroke;
    - purple sweep: switching phone;
    - green double-blink: task done;
    - red: error (the blink pattern encodes the kind).
  - Brightness capped low.
- **Data flow:**
  - The Clicker derives its own state locally (Wi-Fi, server, Bluetooth, taps).
  - The hub pushes what only it knows through a new compact DeviceCommand, e.g.
    `{op:"ui", phone:"iQOO", run:"idle|working|done|failed", task:"…", step:n}`. Add it to `contracts/` and log it.
  - Send it on run events and phone switches, throttled.
  - Confirm that older firmware ignores unknown ops safely, and send `ui` only when the hello's `fw` is new enough.
- **Testable without the board:**
  - Pure state→scene logic plus a renderer.
  - A native test renders **every state and key animation frame to PNG at 72×40, upscaled ×6** with U8g2's full-buffer
    path, into `docs/clicker-screens/`. Embed them in the test script so the owner reviews them before flashing.
  - LED patterns are unit-tested as timelines.

## UI: an app, not a web page

**Computer** (the website; 1024–1600 px first, still usable on a phone browser), laid out like WhatsApp / Telegram /
Slack desktop:
- **Sidebar:** your phones. Each row has:
  - a live mini screen as the avatar;
  - its name and a last-activity line;
  - a Clicker glyph (attached / on another phone / none);
  - a live status dot, "AI is working…", and unread badges.
  - **Add phone** at the top; Routines and History at the bottom.
- **Conversation per phone:**
  - Your tasks are your messages.
  - The AI's replies stream in: a working bubble with live steps, inline screenshots with taps marked, the answer.
  - Setup and Clicker events appear as small system messages.
- **Composer** pinned at the bottom ("Tell the AI what to do on iQOO"), with suggestion chips, ⌘Enter, and a clear
  Stop while working.
- **Right panel** (toggle): the **live screen** (refreshes while visible), the Clicker card (Attach / Use it here /
  Detach), and Details, collapsed.
- **First run:** an empty app window with one action, **Add phone**. After the first phone: "Attach a Clicker so the AI
  can tap", with the action.
- **App feel:**
  - no page scroll; panes scroll on their own;
  - ⌘K switcher, ⌘N new task, Esc;
  - notifications when a task finishes;
  - optimistic updates; live over the UI socket, never by reload.
- **Mocks:** an onboarding simulator for `pnpm --filter ./web dev`.

**Phones** (PhoneBridge Android + iPhone, device-aware):
- **iPhone:** safe areas and Dynamic Island, sheets, swipe-back, haptics.
- **Android:** edge-to-edge, predictive back, haptics.
- Compact and large layouts on both.
- **Home after setup:**
  - **This phone**: linked, screen visible to the AI.
  - **Clicker**: attached and connected / on <phone> · Use it here / Attach Clicker.
  - **What the AI is doing now**, mirrored live.
  - Everything else under Details.
- Report every setup step to `POST /app/setup-progress {step, state, detail?}`. Steps: linked, screen, permissions,
  clicker_found, clicker_connected, clicker_wifi, clicker_online, test_tap, ready. These are pushed live to the
  computer.
- **iPhone "Clicker connected"** comes from `/app/status`: iOS hides HID devices from CoreBluetooth.

**Design:** neobrutalism, unified across computer and phones.
- Update `design/system.md` + `design/tokens.json` with:
  - the chat components: bubbles, step bubble, image bubble, system message, typing indicator, sidebar row, badges,
    composer;
  - the Clicker glyph and its three states;
  - motion tokens: message insert, typing, screen crossfade, step stamp, sheet/page transitions, press; reduced motion
    respected.
- Keep "Bench" for the computer and "Board" for the phone apps if they still fit; otherwise unify. Record the choice.

## Execution rules

- **Phases run sequentially.** Inside a phase, lanes run in parallel only on **disjoint directories**: one lane each
  for `cloud`, `agent`+`packages/core`, `web`, `apps/android`, `apps/ios`, `firmware`.
- **The lead owns `contracts/`** and logs every change in `docs/contract-changes.md` before lanes start.
- **Models:**
  - **opus**, effort high: data model/contracts, cloud, agent/core, onboarding/attach state machines, iOS
    AccessorySetupKit, the app-like web UI, firmware (b), and the Clicker display/LED system.
  - **sonnet**, effort medium: restyles, copy, mocks, tests, firmware (c).
  - effort low for trivial lanes.
  - Pass `model` and `effort` on every Agent call (owner-authorized).
- **Skills:** UI lanes load `frontend-design:frontend-design`. Agent SDK work loads `claude-api`. Crawling uses
  Crawl4AI only (load `crawl4ai-mcp`).
- **Headroom** per `~/.claude/CLAUDE.md`: declare the plan, tag every agent, and give every task an outcome.
- **Never deploy or migrate during a live run:** check D1 `runs.status IN ('queued','running','waiting_approval')`
  first, and stop the chain if it isn't zero. No pushing, no destructive git. Commit per phase. Never print secrets.
- **Don't get stuck:** at most 2 retries with a different approach, then record the failure and continue.
  - iOS device builds: use `CODE_SIGN_ENTITLEMENTS=PhoneBridge/PhoneBridge-NoLinks.entitlements`. AccessorySetupKit
    needs Info.plist keys only.
  - Android: `JAVA_HOME=/Applications/Android Studio.app/Contents/jbr/Contents/Home`.

## Phases

0. **Safety + model (lead, opus).**
   - Tag, back up, write `docs/ROLLBACK.md`.
   - Read: `contracts/`, `cloud/src/hub/DeviceHub.ts`, `cloud/src/auth.ts`, `cloud/migrations/`, `web/src`, the
     `apps/*` UI and setup code, `agent/src`, `packages/core/src`, `firmware/src/hid/BleHid.cpp`,
     `firmware/src/setup/`, and the memory files in `~/.claude/projects/-Users-george-esp-auto/memory/`.
   - Write the decisions file:
     - the model;
     - the data design (tables, token → phone lookup, hubs);
     - a UI-word → code mapping;
     - every flow with the exact taps per platform;
     - ASCII wireframes for the computer app and both phone apps;
     - whether the current firmware already advertises the setup service in mouse mode.
1. **Contracts (lead), then cloud (opus) + agent/core (opus) + firmware (opus: (a)(b) and the display/LED system;
   sonnet: (c)), in parallel.** Tests and fixtures for all. The firmware lane may do bonding first, then display/LED,
   in sequence.
2. **Design system (1 opus lane).**
3. **Build (3 parallel lanes):**
   - **web** (opus): check it with the Claude browser pane at 1440 and 390 px.
   - **Android** (opus): `./gradlew :core:test :app:assembleDebug` must pass.
   - **iPhone** (opus): `swift test` and the simulator build must pass.
4. **Copy pass (1 sonnet lane):** every string on computer and phones against the word rules. Write
   `docs/decisions/copy-glossary.md`.
5. **Ship (lead):**
   1. Everything green: typecheck, every package's tests one by one (rerun `tools/sim`'s flaky socket test alone if it
      fails), Android, iOS, firmware native tests + build + Clicker screen PNGs.
   2. Rollout per fix 3 (migrate → deploy → **flash the Clicker** per fix 5 → confirm the new `fw` and the detected
      screen in the hello → smoke test → clear phones last). Rebuild/restart the runner
      (`pnpm --filter @esp-auto/agent install-runner`).
   3. Install the phone apps if reachable: `adb -s 10BD1605RL0001K install -r …`,
      `xcrun devicectl device install app --device 00008140-000839440AE8401C …`.
   4. (Flashing happens in step 2 of the rollout, per fix 5.)
   5. Write `docs/TESTING-2026-11-14.md`:
      1. Optional: build PhoneBridge once from Xcode for one-scan iPhone linking.
      2. Open esp-auto → Add phone → scan with the iQOO.
      3. Attach the Clicker on the iQOO.
      4. Add the iPhone.
      5. Attach the same Clicker to the iPhone from the computer.
      6. Use it here on each.
      7. One task on each.
      8. The flash result (version, how it was flashed, the USB recovery command), and what the OLED/LEDs should show at
         each step above (with the rendered
         PNGs).
      9. Known gaps.
   6. Close all headroom tasks. End with a short summary: what shipped, what's untested on devices, and the paths.
