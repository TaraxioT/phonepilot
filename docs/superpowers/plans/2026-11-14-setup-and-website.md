# Phase: app does setup, website does tasks (2026-11-14)

**How it should feel.** You open the website from any browser, anywhere, type what the phone should do, and watch it
happen. The PhoneBridge app is only for setting up: once, it connects the board to Bluetooth, Wi-Fi and the cloud,
gets every permission it needs, and keeps screen sharing running. No developer options, no copied tokens, no
hotspot page.

- **Website:** https://esp-auto.mathew.workers.dev, signed in with your email through Cloudflare Access.
- **App:** setup wizard + a status screen. No task box.
- **Model:** Sonnet 5.5 (`AGENT_MODEL` overrides it).

**Milestone (definition of done):** the user types a task on the website, from a phone browser or a laptop, and the
iQOO carries it out through the board. First tasks: "Open Settings → About phone and tell me the Android version",
"Set an alarm for 7:00".

## Contracts (Lead, done)
`contracts/src/setup.ts`: Bluetooth setup service (UUIDs, `SetupCommand`, `SetupStatus`, `WifiNetworkList`, 512-byte
values, MTU 517) and `APP_ROUTES` (bridge-token, status, test-tap). Fixtures in `contracts/fixtures/Setup*`, `WifiNetworkList*`.

## Lane F — Bluetooth setup service in the firmware
- F6: GATT service on the existing NimBLE peripheral, with all three characteristics encrypted (bonded link only).
  The setup UUID goes in the scan response. `control` parses `SetupCommand` with ArduinoJson and rejects bad JSON
  with an ATT error.
  - `scan_wifi`: async scan, top 7 by RSSI, de-duplicated, hidden SSIDs dropped, then notify `networks`.
  - `set_wifi`: save and join; stops the captive portal if it's open.
  - `set_server`: `Settings::setServer`, then reconnect the bridge socket.
  - `reboot`.
  - `forget`: same as holding BOOT.
  - `status`: notify on every Wi-Fi or server change, with `err` codes.
  - The captive portal stays as the fallback.
- F7: commit a 4 MB env (the Mac board is an N4R2-class module, `min_spiffs.csv`) and flash the Mac board.
- Tests: native unit tests for command parsing against the contract fixtures; on-device check with a BLE client.

## Lane C — `/app/*` (setup only)
- C6: `cloud/src/routes/app.ts` implements `APP_ROUTES`, using phone-token auth (`verifyRigToken(env, rigId, "phone", token)`).
  - `POST /app/bridge-token`: rotates `bridge_token_hash`, closes any open bridge socket for the rig, and returns the new token once.
  - `GET /app/status`: `RigStatus`.
  - `POST /app/test-tap`: sends one `tap` through the hub and returns the `DeviceAck`.
  - Tests in `cloud/test/app.test.ts`.
- C7: make sure `/app/*` is reachable without Cloudflare Access (same treatment as `/ws/*`), checked with curl.

## Lane D — the Android app becomes a proper setup app
Jetpack Compose + Material 3, brand colours from `design/brand`, dark by default, edge to edge.
- D4 setup wizard, resumable at any step, skipping steps that are already done:
  1. Welcome.
  2. Connect to your server: scan the pairing QR with the Google code scanner (no camera permission). Skipped if already paired.
  3. Permissions, one screen with a "Grant" button per row, each re-checked on resume:
     - Nearby devices (`BLUETOOTH_SCAN` neverForLocation, `BLUETOOTH_CONNECT`)
     - Notifications
     - Battery unrestricted (`ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`)
     - Background power (vivo/iQOO intent `com.iqoo.powersaving.battery.high.power.jump`, only if it resolves)
     - Read the screen layout (`TreeService` accessibility, read-only, recommended)
  4. Find your board: BLE scan filtered on `SETUP_SERVICE_UUID`.
  5. Pair: `createBond`. Tip: leave "contacts and call history" off.
  6. Wi-Fi: `scan_wifi` → list, plus "Other network", then password → `set_wifi`, showing live status.
  7. Connect to the cloud: `POST /app/bridge-token` → `set_server`, then wait for `server: online` and `GET /app/status`.
  8. Screen sharing: start it.
  9. "Watch this": a target on screen, `POST /app/test-tap` at its centre, and the app confirms the touch landed.
  10. Ready: "Give your phone tasks at <website>", with buttons to open and to share the link.
- D5 status screen: board, Wi-Fi, cloud, screen sharing and permissions, each with a one-tap fix. Settings: change
  Wi-Fi, run setup again, forget the board. A notification when sharing stops ("Tap to resume").
- Tests: unit tests for the wizard state machine and for the JSON against the contract fixtures; installed on the iQOO.

## Lane W — the website is where tasks are given
- W5 task-first home page:
  - A big "What should your phone do?" box with the rig picker and suggestion chips.
  - The live run underneath: latest screenshot, steps as they happen, Stop.
  - Approvals inline.
  - The answer at the end.
- History and routines one click away.
- Works well on a phone browser (it's the main remote).
- Installable as a web app (the manifest already exists).
- Tests with the existing mocks, then a check against the live Worker.

## Order
F6, C6/C7, D4/D5 and W5 run in parallel; D4 tests against fakes until F6 and C6 land. Then the Lead flashes and
deploys, and the user runs setup in the app once and types the milestone tasks on the website.
