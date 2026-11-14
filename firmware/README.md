# Clicker firmware (ESP32-S3)

PlatformIO project for the Clicker. Envs: `s3_4mb` (the Clicker: 01Space ESP32-S3-0.42OLED, 4 MB flash, 72×40 OLED,
WS2812B on GPIO39), `s3` (N16R8 bench board) and `native` (host unit tests).

```
pio test -e native     # host tests (Unity); also renders the screen PNGs into docs/clicker-screens/
pio run -e s3_4mb      # build for the Clicker; flash the app only (LEDGER F-34)
pio run -e s3          # build for the N16R8 bench board
```

fw 0.3.0 adds: phone ↔ bond mapping (setup `claim`, hub `select_phone`), the OLED + LED (`src/ui`, its own task;
`ui` and `set_hw` hub commands) and the B button. The rendered screens are listed in
[`docs/clicker-screens/index.md`](../docs/clicker-screens/index.md).

fw 0.3.1: the Clicker keeps advertising while one phone is connected (open, no white list) and stops only when both
link slots are used, so a second phone can attach; a brand-new phone that the current selection does not admit gets a
setup-only link (setup service, no HID reports, 120 s to be selected). HID reports go to the HID peer only. LEDGER F-47.

fw 0.3.2: nothing on the screen is hardcoded: a phone name shows only while that phone is the connected Bluetooth peer
(the hub's `ui` carries `phoneId`), otherwise the scene is drawn with glyphs only (LEDGER F-48). The B button gets a
pairing mode (F-49, F-50).

### The B button (GPIO0, the BOOT button)

| Press | What it does | Event to the hub |
|---|---|---|
| single click | pairing mode on for 120 s (a second click ends it early) | `button` `pair_on` |
| — | pairing mode ends: second click, 120 s up, or a phone `claim`s | `button` `pair_off` |
| double click | status card for 5 s (live phone name, Wi-Fi / server / Bluetooth) | `button` `status` |
| held 10 s | forget Wi-Fi and server settings (bonds kept) and restart; RESET countdown from 5 s | — |

A click is a press shorter than 0.6 s; a single click is confirmed 0.35 s after release (so a double click never
toggles pairing). Any press held longer than 0.6 s and released before 10 s does nothing. **Pairing mode**: the screen
shows PAIR, the Clicker's own Bluetooth name suffix (e.g. `3B9D-T`, from the board's MAC) and a draining bar; the LED
breathes blue. The Clicker advertises openly (no white list) even while a phone is connected, and any phone that pairs
gets a setup-only link, even one whose bond an older phone id still owns (an iPhone after a phone reset), so it can
`claim`; `select_phone` then makes it the Clicker's phone. Reading GPIO0 at runtime cannot enter download mode; only
holding it while the board resets does.

**Python note:** the pioarduino platform (Arduino core 3.3.x) refuses Python 3.15, which Homebrew's `pio` uses.
Run PlatformIO from a Python 3.14 venv instead:

```
uv venv -p python3.14 ~/.local/share/pio-py314
VIRTUAL_ENV=~/.local/share/pio-py314 uv pip install platformio==6.2.0
~/.local/share/pio-py314/bin/pio test -e native
```

Rulings made in this lane are in [`LEDGER.md`](LEDGER.md).
