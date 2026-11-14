# Clicker firmware (ESP32-S3)

PlatformIO project for the Clicker. Envs: `s3_4mb` (the Clicker: 01Space ESP32-S3-0.42OLED, 4 MB flash, 72×40 OLED,
WS2812B on GPIO39), `s3` (N16R8 bench board) and `native` (host unit tests).

```
pio test -e native     # host tests (Unity); also renders the screen PNGs into docs/clicker-screens/
pio run -e s3_4mb      # build for the Clicker; flash the app only (LEDGER F-34)
pio run -e s3          # build for the N16R8 bench board
```

fw 0.3.0 adds: phone ↔ bond mapping (setup `claim`, hub `select_phone`), the OLED + LED (`src/ui`, its own task;
`ui` and `set_hw` hub commands) and the B button (short: status card; 3 s: attach mode; 10 s: forget Wi-Fi and
server). The rendered screens are listed in [`docs/clicker-screens/index.md`](../docs/clicker-screens/index.md).

fw 0.3.1: the Clicker keeps advertising while one phone is connected (open, no white list) and stops only when both
link slots are used, so a second phone can attach; a brand-new phone that the current selection does not admit gets a
setup-only link (setup service, no HID reports, 120 s to be selected). HID reports go to the HID peer only. LEDGER F-47.

**Python note:** the pioarduino platform (Arduino core 3.3.x) refuses Python 3.15, which Homebrew's `pio` uses.
Run PlatformIO from a Python 3.14 venv instead:

```
uv venv -p python3.14 ~/.local/share/pio-py314
VIRTUAL_ENV=~/.local/share/pio-py314 uv pip install platformio==6.2.0
~/.local/share/pio-py314/bin/pio test -e native
```

Rulings made in this lane are in [`LEDGER.md`](LEDGER.md).
