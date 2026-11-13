# Spike results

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

## S5 — Android BLE touch digitizer and MediaProjection (lane D) — touch PASS, consent pending 👤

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

**MediaProjection consent.** Pending 👤: the user starts screen sharing in the app. To record: whether each start
prompts (expected on Android 14+, since tokens are single-use); whether locking the phone or OriginOS ends the
projection; and how long the service survives in the background with the OriginOS settings on.

**Decision.** Touch mode stays the Android default; the `abs_mouse` fallback is not needed. Change
`app_switcher` to `GUI+TAB`, and launch apps through the app drawer's search, not a key.

