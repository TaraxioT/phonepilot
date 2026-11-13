# Spike S4 — BLE HID + WSS/TLS soak (throwaway)

`soak.mjs` sends N taps through the hub (`POST /internal/rigs/:rig/commands`) to the real bridge, which is connected
over WSS (through a Cloudflare quick tunnel to a local `wrangler dev`, so TLS is real and verified against the
ESP-IDF CA bundle). With `--page` it also counts pointerdowns seen by the phone (spikes/s1-pointer-check page).
Heap: `info` lines in the Pi's serial log (`/tmp/pb.log`), sampled every 10 s during the run.
