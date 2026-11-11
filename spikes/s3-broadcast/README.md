# Spike S3: broadcast extension on the iPhone

Question: can the ReplayKit Broadcast Upload Extension hold the hub WebSocket, answer on-demand frame requests
and run Vision OCR inside its memory limit for 30 minutes while other apps are in front?
Pass: no extension crash in 30 min; p50 frame (1024 px, OCR on) < 800 ms; peak memory < 40 MB.

- `S3Hub.swift`: stand-in DeviceHub (Network.framework). Accepts `/ws/phone` with the Bearer token, asks for a
  frame every 2 s (`maxSide 1024, quality 0.7, ocr true, settleMs 300`) and logs round-trip time, JPEG size and
  OCR box count. It never stores images or OCR text (the phone is a daily phone).
- `run.sh`: quick tunnel + hub + pairing + 30-minute run + pulls the extension's CSV (Debug builds write
  `metrics/broadcast-*.csv` into the App Group container) and prints `summarize.py`'s summary.

Round-trip time includes the 300 ms settle wait and the tunnel (≈ 60 ms extra in a fake-phone check).
Results go to `docs/spike-results.md`.
