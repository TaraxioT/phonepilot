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
