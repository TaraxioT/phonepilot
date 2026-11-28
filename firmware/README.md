# Phonepilot Keyboard firmware (ESP32-S3)

PlatformIO project for the Phonepilot Keyboard (called "Clicker" until 2026-11-25 and "Tappet Keyboard" until
2026-11-29; "Clicker" stays in identifiers and older docs). From fw 0.3.7 its Bluetooth name is
`Phonepilot Keyboard XXXX-<M>` (0.3.6: `Tappet Keyboard XXXX-<M>`; before: `Clicker-XXXX-<M>`). Envs: `s3_4mb` (the Keyboard: 01Space
ESP32-S3-0.42OLED, 4 MB flash, 72×40 OLED, WS2812B on GPIO39), `s3` (N16R8 bench board: no screen of its own, large
WS2812 on GPIO48) and `native` (host unit tests).

```
pio test -e native     # host tests (Unity); also renders the screen PNGs into docs/clicker-screens/
pio run -e s3_4mb      # build for the Keyboard; flash the app only (LEDGER F-34)
pio run -e s3          # build for the N16R8 bench board
```

fw 0.3.0 adds: phone ↔ bond mapping (setup `claim`, hub `select_phone`), the OLED + LED (`src/ui`, its own task;
`ui` and `set_hw` hub commands) and the B button. The rendered screens are listed in
[`docs/clicker-screens/index.md`](../docs/clicker-screens/index.md).

fw 0.3.1: the Keyboard keeps advertising while one phone is connected (open, no white list) and stops only when both
link slots are used, so a second phone can attach; a brand-new phone that the current selection does not admit gets a
setup-only link (setup service, no HID reports, 120 s to be selected). HID reports go to the HID peer only. LEDGER F-47.

fw 0.3.2: nothing on the screen is hardcoded: a phone name shows only while that phone is the connected Bluetooth peer
(the hub's `ui` carries `phoneId`), otherwise the scene is drawn with glyphs only (LEDGER F-48). The B button gets a
pairing mode (F-49, F-50).

fw 0.3.3:
- **LED on boards without a screen** (F-53): the `s3` build (N16R8 bench board) drives its large RGB LED on GPIO48 by
  default, so a headless Keyboard shows its state. Pairing mode now breathes blue fast (1 s) instead of like "waiting to
  be attached" (3 s), and a running task breathes green instead of the steady dim green of "ready". See the LED table
  below.
- **Local status page** (F-54): on the home network open `http://phonepilot-xxxx.local/` (from 0.3.7; `tappet-xxxx` on
  0.3.6, `clicker-xxxx` before, e.g. `http://phonepilot-f429.local/`) or the Keyboard's IP. It shows Wi-Fi, server, the connected
  phone, pairing mode, pointer mode, hardware, uptime and memory, refreshing every 2 s; `/status.json` has the same data.
  Read-only, never shows the bridge token or Wi-Fi password, and runs only while the Keyboard is on Wi-Fi with the setup
  portal closed. The fallback setup portal is the open hotspot `Phonepilot-Setup` (from 0.3.7; `Tappet-Setup`
  on 0.3.6, `PhoneBridge-Setup` before).
- **OTA rollback** (F-24): an OTA image must reach the server (first WebSocket open) within 5 minutes of its first
  boot, or the Keyboard rolls back to the previous image by itself. Images flashed over USB are not affected. The
  download uses HTTP/1.0, so a chunked response can't corrupt the image stream.
- Hub commands with an explicit `null` for an optional field are acked `bad_command`, like zod rejects them; only
  `select_phone`'s `phoneId` may be `null` (F-10).
- `set_hw` that is valid but can't be saved to NVS is acked `internal`, not `bad_command` (F-40).
- Screen and LED overlays no longer come back when `millis()` wraps after ~49.7 days (F-51).

fw 0.3.4: **setup over USB** (F-55): the website can set up a Keyboard plugged into the computer, over the serial port,
with the same commands the phone app sends over Bluetooth. See "Setup over USB" below.

fw 0.3.5: **unlock codes** (F-56): the Keyboard keeps each phone's unlock code so it can type it on a locked phone
when nobody is there, and the consumer key `POWER`. See "Unlock codes" below.

fw 0.3.6 (F-57):
- **Bluetooth name** `Tappet Keyboard XXXX-<M>` (e.g. `Tappet Keyboard 3B9D-A`; same XXXX and mode letter as the old
  `Clicker-3B9D-A`), advertised as the shortened `Tappet Keyboard`; status page `http://tappet-xxxx.local/`. Renamed
  again in 0.3.7.
- **Screen upside down** by default: `set_hw {"flip":false}` turns it back (stored, applied at once, reported in the
  hello's `hw.screen.flip`). From the serial console:
  `{"t":"cmd","id":"01JFLIPBACK000000000000000","cmd":{"op":"set_hw","flip":false}}` (`true` flips it again).

fw 0.3.7 (F-59): **the product is Phonepilot.**
- **Bluetooth name** `Phonepilot Keyboard XXXX-<M>` (e.g. `Phonepilot Keyboard 3B9D-A`; same XXXX and mode letter as
  before). The hello and `setup-status` name is `Phonepilot Keyboard 3B9D`. The advertisement has 18 bytes for the name,
  and even `Phonepilot Keyboard` (19) does not fit, so it carries the shortened name `Phonepilot` (flags, appearance,
  HID UUID and the setup UUID in the scan response are as before); a phone shows the full name once connected. Bonds are
  by address and stay. The pairing screen still shows `3B9D-T`.
- Status page `http://phonepilot-xxxx.local/` (e.g. `http://phonepilot-3b9d.local/`), titled "Phonepilot Keyboard
  status"; setup hotspot `Phonepilot-Setup`, portal titled "Phonepilot Keyboard"; Bluetooth manufacturer name
  `Phonepilot` (was `esp-auto`).

Flash from any computer with the board on USB: `pio run -e s3_4mb -t upload --upload-port <port>` (or
`npx phonepilot keyboard`, which finds the port for you). Serial logs: `pio device monitor -b 115200`.

### The B button (GPIO0, the BOOT button)

| Press | What it does | Event to the hub |
|---|---|---|
| single click | pairing mode on for 120 s (a second click ends it early) | `button` `pair_on` |
| — | pairing mode ends: second click, 120 s up, or a phone `claim`s | `button` `pair_off` |
| double click | status card for 5 s (live phone name, Wi-Fi / server / Bluetooth) | `button` `status` |
| held 10 s | forget Wi-Fi, server settings and unlock codes (bonds kept) and restart; RESET countdown from 5 s | — |

A click is a press shorter than 0.6 s; a single click is confirmed 0.35 s after release (so a double click never
toggles pairing). Any press held longer than 0.6 s and released before 10 s does nothing. **Pairing mode**: the screen
shows PAIR, the Keyboard's own Bluetooth name after `Phonepilot Keyboard ` (e.g. `3B9D-T`, from the board's MAC) and a draining bar; the LED
breathes blue fast. The Keyboard advertises openly (no white list) even while a phone is connected, and any phone that pairs
gets a setup-only link, even one whose bond an older phone id still owns (an iPhone after a phone reset), so it can
`claim`; `select_phone` then makes it the Keyboard's phone. Reading GPIO0 at runtime cannot enter download mode; only
holding it while the board resets does.

### The LED

On a Keyboard without a screen (the N16R8 bench board) the LED is the only indicator.

| LED | Meaning |
|---|---|
| blue, slow breathing (3 s) | not set up yet, or waiting for a phone to attach |
| blue, fast breathing (1 s) | pairing mode (single click on B) |
| amber pulse every second | joining Wi-Fi, reaching the server, or installing an update |
| dim green, steady | ready: online with a phone attached |
| green, breathing (2 s) | the AI is running a task on the phone |
| cyan flash | each tap, and each key while typing (an unlock code: one flash for the whole code) |
| purple sweep | switching to another phone |
| green / red double blink | task done / task failed |
| red: 1, 2 or 3 blinks, then a pause | error: Wi-Fi, server, update |
| red, solid | B held: Wi-Fi and server settings are about to be forgotten |

### Setup over USB

The serial console (115200 baud, one line per message) takes `setup <json>` lines, the contract's
`SerialSetupCommand` (`contracts/src/setup.ts`, "Setup over USB"). Lines starting `setup-` are the answers; every
other line is a log line. Try it by hand with `pio device monitor -b 115200` (or any serial monitor sending `\n`):

```
setup {"op":"status"}
setup-ok status
setup-status {"fw":"0.3.7","mode":"touch","wifi":"unset","server":"unset","bleConnected":false,"name":"Phonepilot Keyboard F429","pairing":false}
setup {"op":"scan_wifi"}            → setup-ok scan_wifi, then setup-networks {"networks":[…]}
setup {"op":"set_wifi","ssid":"Home","password":"…"}
setup {"op":"set_server","origin":"https://…","rigId":"…","bridgeToken":"…"}
setup {"op":"pair"}                 → pairing mode on for 120 s, like one press of B
setup {"op":"reboot"}   setup {"op":"forget"}
```

`setup-err bad_json` = not JSON, `setup-err invalid` = not a command (`claim` is Bluetooth only), `setup-err busy` =
queue full. A `setup-status` line is printed again after every change of Wi-Fi, server, Bluetooth or pairing state. The
Keyboard never prints the Wi-Fi password or the bridge token. The older console commands (`info`, `reboot`,
`srv …`, CmdEnvelope JSON) still work.

### Unlock codes

A phone left alone locks itself. The hub can give the Keyboard a phone's unlock code (PIN or passcode) and later ask
it to type it on the lock screen; the code is kept only on the Keyboard, never on the server.

- `set_secret {phoneId, text}` stores `text` (0–64 printable ASCII) for that phone in NVS; `text: ""` forgets it. Up
  to 16 phones; a 17th is refused (`internal`), nothing is evicted. Acked `ok` once the NVS write succeeded, then a
  fresh hello goes out.
- `type_secret {phoneId, enter, charDelayMs}` types the stored code like `type` (same timing, `ble_disconnected`
  without an encrypted link) and then ENTER unless `enter` is false. No code for that phone → `bad_command`. If the
  connected phone is known to be another phone → `bad_command`; if it is not known (e.g. an iPhone paired in
  Settings), only when `phoneId` is the phone `select_phone` picked, or nothing is picked.
- The hello's `secrets` lists the phone ids that have a code; it is always sent.
- Codes survive a reboot. `select_phone`'s `keep` forgets the codes of phones that are no longer attached; setup
  `forget` (Bluetooth or USB) and holding B for 10 s forget all of them.
- A code is never logged, printed, acked, put in an event, the hello or the status page, or drawn: while one is typed
  the screen shows one key-press echo and the LED flashes once, the same for every code. `info` prints only how many
  codes are stored.
- **The codes are not encrypted on the Keyboard** (NVS encryption is off on these builds): anyone holding the board
  with a flash reader can read them. Treat the Keyboard like a key to those phones.

**PlatformIO note:** the pinned pioarduino platform (Arduino core 3.3.x) needs PlatformIO Core 6.2.0 on Python
3.10–3.14. It refuses Python 3.15 (Homebrew's `pio`) and a suffixed Core such as `6.2.0.post1` ("not compatible with
PlatformIO Core v6.2.0-post.1"). `npx phonepilot keyboard` checks every PlatformIO it finds and, when none fits, sets
up its own in `~/.phonepilot/platformio` with uv. By hand:

```
uv venv -p 3.13 ~/.phonepilot/platformio
uv pip install --python ~/.phonepilot/platformio/bin/python platformio==6.2.0
~/.phonepilot/platformio/bin/pio test -e native
```

Rulings made in this lane are in [`LEDGER.md`](LEDGER.md).
