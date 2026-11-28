# Phone HID Agent: Design

Superseded 2026-11-14: the agent runs as a local runner on the Mac (docs/local-runner.md), not in an `AgentContainer`
(Cloudflare Containers) with an Anthropic API key (D7, D9 and the accounts list below).

Status: the first design, agreed 2026-11-11 and kept for its reasoning. Where it and the code disagree, the code and
`docs/decisions/` win.

## Goal

Run automations on an Android phone and/or an iPhone with no jailbreak, root or ADB.
An ESP32-S3 acts as the phone's Bluetooth keyboard and pointer (the "hands"). A
companion app on the phone shares the screen (the "eyes"). A Claude Agent SDK
service on Cloudflare is the "brain". Saved automations replay as cheap
deterministic recipes, and the agent is used only to author a recipe the first time
and to repair it when it breaks.

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | **Bluetooth LE HID is the primary link** to the phone. USB HID is out of scope for v1. | The phone's port stays free for charging, one firmware serves both OSes, and most prior projects converged on it (Pilot, cccat6/iphone-agent-harness, getGate/oh-my-phone-use, BlueHIDFlow). |
| D2 | **Three pointer modes**, each with its own HID report map and BLE name suffix: `touch` (Android digitizer), `abs_mouse` (iOS 18+, pending spike S1), `rel_mouse` (fallback with corner homing and calibration). | Android accepts absolute touch. iOS accepts only a pointer through AssistiveTouch, and absolute mouse support is reported but undocumented. On iOS 18+, relative-mode drags reportedly become taps. iOS caches the HID descriptor, so changing mode must look like a new device. |
| D3 | **The ESP32 is a thin relay.** It turns JSON commands into HID reports, knows nothing about apps and holds no logic. It connects **outbound** over WSS to the Worker. | Simple firmware and no open ports at home. The hi-unc1e write-up found that putting video and agent logic on the board caused timing conflicts. |
| D4 | **The phone's companion app is the eyes.** On iOS a ReplayKit Broadcast Upload Extension, on Android a MediaProjection foreground service. Frames are sent **on demand** (the server asks, the app replies with a fresh JPEG plus on-device OCR boxes). Android may also send a read-only accessibility tree. | Works on both OSes, the phone stays on normal Wi-Fi, and nothing is streamed when idle. AirPlay on the ESP32 was rejected (iOS only, GPL, board memory and timing). |
| D5 | **Recipes first, agent second.** An agent session explores a task once and saves a recipe (steps plus `expect` checkpoints). Recipes replay in a Cloudflare Workflow without LLM calls. When a checkpoint fails, a repair agent session finishes the job and proposes a draft new version for the user to promote. | Per-step vision agents take seconds per step, cost money and vary run to run. Fixed scripts are cheap and repeatable. |
| D6 | **Fast paths before tapping.** On iOS, run a Shortcut through Spotlight (Cmd+Space, type the name, Enter). On Android, search for and launch apps by keyboard. Tap-by-OCR-text is preferred over raw coordinates. | Fewer steps that can break. |
| D7 | **Hosting is all Cloudflare.** A Worker serves the API and web UI. A `DeviceHub` Durable Object per rig holds the bridge and phone WebSockets. An `AgentContainer` (Cloudflare Containers) runs `@anthropic-ai/claude-agent-sdk` with in-process MCP phone tools. A `RecipeRunWorkflow` (Workflows) replays recipes. D1 stores records, R2 stores frames, Cron Triggers run schedules, and Cloudflare Access protects the UI. | The user's platform. Agent SDK on Containers is a known pattern (Worker, then DO, then container); the SDK spawns a CLI subprocess and cannot run in a bare Worker. |
| D8 | **Human approval before irreversible taps.** A pre-tool hook blocks taps whose target has nearby OCR text matching the approval keyword list until the user approves in the web UI. Default deny after 10 minutes. | The agent acts on a real phone with real accounts. |
| D9 | **One agent per phone at a time.** The container and DeviceHub are keyed by `rigId`, which serializes runs. A kill switch releases all HID input, pauses the rig, cancels the agent and terminates the workflow. | Two runs on one phone would fight. A stuck "finger down" must always be recoverable. |

## Vocabulary

- **Bridge**: the ESP32-S3 board running our firmware.
- **Phone app**: the companion app (iOS or Android) that answers frame requests.
- **Rig**: one bridge paired with one phone. `rigId` keys every per-phone object.
- **Frame**: one JPEG screenshot plus OCR boxes (plus the Android accessibility tree when enabled).
- **Recipe**: a versioned JSON step list with parameters and `expect` checkpoints.
- **Run**: one execution, of kind `agent` (free-form prompt), `recipe` (replay) or `repair`.

## Hardware and accounts

- Bridge: ESP32-S3 N16R8 (16 MB flash, 8 MB octal PSRAM), powered by any USB charger.
- Cloudflare: Workers **Paid** plan (required for Containers), D1, R2, Workflows, Access.
- Anthropic API key, used inside the container only. Model `claude-opus-5-5`.
- iOS: Apple Developer account (paid gives 1-year profiles and TestFlight; free profiles expire every 7 days). iPhone with AssistiveTouch on.
- Android: sideloaded APK. Android 13+ needs "Allow restricted settings" for the accessibility service.

## Open assumptions (confirm before Wave 1 ends)

- A1: Target phones and OS versions. The plan assumes one iPhone on iOS 18+ and one Android 13+ phone.
- A2: The phones are dedicated automation phones, not daily drivers. If not, the recipe scope shrinks and approvals tighten.
- A3: Portrait orientation only in v1.
- A4: Typing through HID is US-ASCII only. On Android, other text goes through the clipboard (set by the phone app, then pasted). On iOS, non-ASCII text is rejected in v1 (a clipboard Shortcut path is a later addition).

## Out of scope for v1

USB HID transport, landscape apps, multiple phones per bridge, phone calls / HFP,
audio capture, AirPlay ingestion, multi-user tenancy.

## Prior art studied

onehumanbeing/esp32-iphone-agent (AirPlay on the ESP32), hi-unc1e/esp32-iphone-agent
(pointer verification before and after each tap), cccat6/iphone-agent-harness (Safari
harness, clipboard Shortcut, skills), getGate/oh-my-phone-use (MCP plus Claude skill,
ReplayKit), Pilot (cloud relay, ESP32 connects outbound), antgroup/BlueHIDFlow (MQTT, abs
touch), xiaozhuai/iscrcpy (N16R8, USB/BLE fallback), Aico (companion-app fast paths),
AScript / iEasyClick docs (iOS abs-mouse support and rel-mode swipe breakage on iOS 18).
