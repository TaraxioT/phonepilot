# Spike results

Superseded 2026-11-14: the agent runs as a local runner on the Mac (docs/local-runner.md), not in a Cloudflare
Container. S2 below is history, and its spike (`spikes/s2-agent-container/`) has been deleted.

## S2 — Agent SDK in a Cloudflare Container (lane A) — PASS

**Setup.** Worker `esp-auto-s2-spike` (`spikes/s2-agent-container/`) → `SpikeContainer` (`@cloudflare/containers`
0.3.7, `standard-1`, node:22-slim, linux/amd64) → `@anthropic-ai/claude-agent-sdk` 0.3.321 with `claude-opus-5-5`,
`effort: "low"`, `tools: []` and one in-process MCP tool `ping_image` that returns a 16×16 red PNG `image` block plus
the text `pong`. `POST /spike` times the round trip inside the Worker; `POST /spike/destroy` forces a cold start. The
container ran in SIN (Singapore). 2026-11-14, 8 runs, $0.02 in total.

| Run | Worker total | Container handler | SDK init | API time | Result |
|---|---|---|---|---|---|
| cold1 | 7.50 s | 6.49 s | 2.41 s | 3.69 s | ✅ red, pong, 1 tool call |
| warm1 | 5.13 s | 5.09 s | 0.84 s | 3.91 s | ✅ |
| warm2 | 3.73 s | — | — | — | ❌ Claude Code exited 143 (SIGTERM) |
| warm3 | 4.94 s | 4.90 s | 1.08 s | 3.79 s | ✅ |
| cold2 | 7.28 s | 6.09 s | 2.29 s | 3.22 s | ✅ |
| warm4–6 | 4.46–5.24 s | 4.42–5.20 s | 0.89–1.03 s | 3.23–4.26 s | ✅ ×3 |

| Measure | Value | Target |
|---|---|---|
| Final result text through `POST /spike` | 7 of 8 runs | received ✅ |
| Cold start (whole request, fresh container) | 7.3–7.5 s; container boot ≈ 1.0–1.2 s, SDK init 2.3–2.4 s | < 15 s ✅ |
| Warm overhead (Worker total − API time) | 0.98–1.28 s | < 3 s ✅ |

**Findings.**
- The model sees the image: every successful run named the colour and the text.
- Claude Code adds a line naming a file it saved the image to, next to an MCP tool's image block. The model sometimes
  mentions it. Harmless.
- One run in eight failed: the Claude Code subprocess got SIGTERM 3.7 s in, while the container stayed up (the next
  run was its fourth request). The cause is unknown and didn't recur in 5 more runs. The agent runner already turns
  this into `done failed` with the error. A retry is not built; revisit if it shows up in real runs.
- The first two attempts failed with the API error "This API key is not scoped to a workspace" (no tokens billed).
  The agent now passes an optional `ANTHROPIC_WORKSPACE_ID` secret as Claude Code's `ANTHROPIC_CUSTOM_HEADERS`
  (`anthropic-workspace-id`). Once that was set, the same key worked with and without the header, from the Mac, from
  local Docker and from inside the container (`POST /spike/diag`), so the cause of the rejection is unknown. The
  optional header stays.
- Running the amd64 image on Apple Silicon Docker (qemu) crashes Claude Code's Bun runtime with `MemoryExhaustion`. For
  local runs, build the image for `linux/arm64`.

**Decision:** the Agent SDK runs in a Cloudflare Container (`agent/Dockerfile`, `AgentContainer`). No fallback needed.

## S3 — iOS broadcast extension (lane I) — PARTIAL, 30-minute run pending 👤

**Setup.** iPhone 16 Pro, iOS 27.0.1, Debug build of `PhoneBridge` + `PhoneBridgeBroadcast`. The stand-in hub
(`spikes/s3-broadcast/S3Hub.swift`) runs on the Mac behind a Cloudflare quick tunnel and sends
`frame_req {maxSide 1024, quality 0.7, ocr true, settleMs 300}` every 2 s. Round-trip time is measured at the hub
and includes the 300 ms settle wait and the tunnel. Rerun with `spikes/s3-broadcast/run.sh`.

**Run 1 (2026-11-12 00:44, 52 s, user stopped it; Core Image encoder, since replaced).**

| Measure | Value | Target |
|---|---|---|
| Frames | 32 answered, 0 `frame_err`, 1 in flight at stop | — |
| Round trip p50 / p95 / max | 530 / 575 / 918 ms | p50 < 800 ms ✅ |
| Phone-side encode / OCR (last frame) | 18 ms / 37 ms | — |
| JPEG | 471×1024, 46–66 KiB | ≤ 512 KiB ✅ |
| OCR boxes per frame | 9–24 (`.fast` reports conf 0.5 for every box) | — |
| Extension footprint | 37.5 MB at stop, **42.7 MB peak** | < 40 MB ❌ |
| Crash | none (`broadcastFinished` ran) | — |

**Findings so far.**
- ReplayKit delivers **884×1920** buffers on this phone, not the native 1206×2622. `hello.screen` now reports the
  native size, which the app writes to the App Group.
- The extension sits at **9.4 MB** before the first frame. Most of the 42.7 MB came from Core Image's Metal context
  and Vision. The encoder now uses VideoToolbox (`VTPixelTransferSession`, average downsampling, into one
  reused BGRA buffer). That build has not yet served a frame on the device.
- Latency has a wide margin: with settle 300 ms, the phone and network add about 230 ms.

**Still to measure (👤 the user starts the broadcast):** a full 30-minute run on the VideoToolbox build, with
other apps in front. Pass if there is no crash, p50 < 800 ms and peak < 40 MB. If the peak stays ≥ 40 MB, the
plan's fallback applies: move OCR to the agent container and keep only JPEG encoding in the extension.

**Decision:** pending the 30-minute run.

## S5 — Android BLE touch digitizer and MediaProjection (lane D) — touch, loop and open_app PASS; locking ends sharing

**Setup.** iQOO 11 (I2212), Android 16 / OriginOS 6, 1440×3200. A 4 MB ESP32-S3 running PhoneBridge fw `0.1.1-4mb`
in `touch` mode, paired as `PhoneBridge-3B9D-T`, driven over USB serial with one `CmdEnvelope` per line
(`spikes/s5-android/bench.py`). Android's view of each touch comes from a debug-only full-screen
`TouchTestActivity` in our app, which logs `MotionEvent.rawX/rawY` and key events (logcat tag `S5`), so no other
app was tapped for the grid. Raw results: `spikes/s5-android/{grid.jsonl,gestures.log,keys.log}`.

**Taps (pass criterion: 20 taps within 1%).**

| Measure | Value |
|---|---|
| Taps | 34 (a 5 × 6 grid from 0.05 to 0.95, plus four corners at 0.01 / 0.99) |
| Seen by Android | 34 / 34, all on the BLE device |
| Within 1% | **34 / 34**; worst error 0.004% on either axis (< 0.1 px) ✅ |
| Ack (`durMs`) / serial round trip | 61 ms / 64–66 ms for `holdMs` 60 |
| Hold seen by Android | 28 ms for `holdMs` 60, 184 ms for 200 (BLE connection-interval batching shortens holds by ~20–30 ms) |

**Gestures.**

| Command | Android saw | Ack |
|---|---|---|
| `swipe` 0.5,0.8 → 0.5,0.2, 300 ms, 20 steps | exact start and end, 29 move samples, 295 ms, one pointer | 318 ms |
| `swipe` 0.2,0.5 → 0.8,0.5, 150 ms, 10 steps | exact endpoints, 15 move samples, 151 ms | 161 ms |
| `long_press` 800 ms | held 754 ms, no movement (above the 400–500 ms long-press timeout) | 801 ms |
| `long_press` 2000 ms | held 1981 ms | 2001 ms |
| `release_all` | ack ok | 0 ms |

The Lead also checked in Settings: a tap opened the Battery row, a 400 ms swipe scrolled the list, and `type`
filled the search field.

**`SYSTEM_KEYS.android`.**

| Action | Candidate | Result |
|---|---|---|
| `home` | consumer `HOME` | ✅ (Lead) |
| `back` | consumer `BACK` | ✅ (Lead) |
| `volume_up` / `volume_down` | consumer `VOL_UP` / `VOL_DOWN` | ✅ media volume 14 → 15 → 14 |
| `app_switcher` | `ALT+TAB` | ❌ only switches to the previous app. **`GUI+TAB` opens Recents** ✅ |
| `search` | consumer `SEARCH` | ❌ delivered as `KEYCODE_SEARCH` to the foreground app; nothing opens, also on the home screen |

Search on OriginOS 6: typing on the home screen does nothing, and a swipe down from mid-screen opens the
notification shade. A swipe up (0.5,0.70 → 0.5,0.35) opens the app drawer with a "Search apps" box. Typing goes into
it only after a tap on the box, and the results then show the app. ENTER only closes the keyboard, so the result
has to be tapped. A contract change is requested in `docs/contract-changes.md`.

**Full loop (hub → phone → board).** Local `wrangler dev` hub, phone paired over `adb reverse tcp:8787`. The board
has no Wi-Fi in this bench, so commands went over serial; frames went through the hub's `/internal/rigs/:id/frame`.

| Measure | Value |
|---|---|
| Frame | portrait 461×1024 JPEG (1440×3200 screen, `maxSide` 1024), 20–55 KB |
| Frame round trip through the hub | 0.49–0.85 s (phone side 445–502 ms: settle 300 + capture/encode ~50, OCR 88–151 ms) |
| OCR | 9–48 boxes per frame; app UI, Settings and launcher text read correctly, boxes line up with the screen |
| A11y | not tested (the accessibility service is optional and not enabled) |
| Tap from OCR | tap at the centre of "Accessibility service (optional)" → Settings › Accessibility opened; the next frame changed (OCR "< Accessibility", "TalkBack", …) |
| Hub reconnect | when `wrangler dev` reloaded, the socket dropped (EOF) and the app reconnected after 1 s; frames kept working |

A frame requested right after a tap that opens a new screen, with `settleMs` 500, caught OriginOS's slide
transition (text cut off at the left edge). The frame after it was clean. Steps that navigate should poll (as
`expect` does) rather than trust a single frame.

**Real `open_app` "Calculator".** `spikes/s5-android/open_app.live.test.ts` runs `packages/core` `performAction`
unchanged (the e855842 drawer flow), with a `HubClient` whose commands go to the board over serial. Run twice, each
starting from an app in the foreground; both opened Google Calculator (`topResumedActivity`
`com.google.android.calculator`). Second run:

| t (ms) | Step | Result |
|---|---|---|
| 0 | consumer `HOME` | ack 19 ms; then sleep 800 |
| 1098 | `swipe` 0.5,0.70 → 0.5,0.35, 250 ms | ack 275 ms; then sleep 700 |
| 2392 | frame (592 ms) | drawer open on the first poll; OCR reads the box as **"Q Search apps"** at y 0.16 (the magnifier is read as "Q") |
| 2459 | tap "Search apps" at 0.24,0.17 | ack 66 ms; then sleep 500 |
| 3357 | `type` "Calculator" | ack 395 ms |
| 3847 | frame (490 ms) | results on the first poll: the query echo "Q Calculator" at y 0.17 (above the box's bottom edge, so filtered out), then "Calculator" at y 0.29 |
| 3914 | tap the result at 0.16,0.29 | ack 66 ms → Calculator in front |

Total 3.9 s. The "Search apps" label matches as a substring, and the below-the-box filter correctly skips the
echoed query. Neither the label nor the timings needed a change; both polls hit on their first frame.

**MediaProjection consent and background.**

- Each start shows Android's system dialog (`MediaProjectionPermissionActivity`; the user accepted in 1.6 s). The
  app asks for a new token every time (`createScreenCaptureIntent`), as Android 14+ requires.
- Sharing ran 3 min 2 s, with PhoneBridge in the background behind Settings, Calculator and the launcher, and
  OriginOS did not kill it. The OriginOS background settings were **not** on yet (no battery exemption).
- **Locking ends sharing.** The projection's stop callback fired 6 ms before the keyguard was shown; the service
  stopped, the notification went away and the socket closed (`1000 stopped`), as ruling 5 intends. After a lock,
  sharing needs a new consent dialog and a 👤 tap. (Trigger: a manual power-button lock at 23:04:27.)
- **Idle test.** Sharing restarted, PhoneBridge in front, no input for 68 s (`lastUserActivityTime`), watched every
  3.5 s over adb: screen awake, no keyguard, projection on, and a frame afterwards came back in 0.6 s. The phone
  was charging over USB with Developer options "Stay awake" on (`stay_on_while_plugged_in` 15), so the 15 s screen
  timeout does not lock it. The 23:04 lock was the user pressing the power button (confirmed by the user),
  not the timeout. On battery, the 15 s timeout would turn the screen off and lock, which ends sharing
  (not tested: the phone stays on USB for adb).
- **OriginOS background settings** after the user's pass: battery unrestricted is confirmed (deviceidle user
  whitelist, standby bucket 5). On OriginOS 6, Autostart and high background power use are one switch, under
  Background power control ("Allow background power usage" vs "Smart control"). That switch and the Recents lock
  can't be read over adb, so their state is unknown. Even without them, sharing survived 3 min in the background.

**Decision.** Touch mode stays the Android default; the `abs_mouse` fallback is not needed. Change
`app_switcher` to `GUI+TAB`, and launch apps through the app drawer's search, not a key (done in e855842 and
verified on the phone). Since locking ends sharing, the runbook must keep the phone from locking during a run: keep it charging
with "Stay awake" on, or set a screen timeout longer than the run's longest pause, and the agent should report `phone_offline` as "the
phone locked; start screen sharing again".

