# Lane F rulings ledger

Decisions made while implementing the firmware where the plan or contract left room. Newest last.

| # | Task | Ruling | Why |
|---|---|---|---|
| F-1 | setup | Platform = pioarduino `55.03.312-1` (Arduino core 3.3.12, ESP-IDF 5.5.5), run from a Python 3.14 venv. | The plan asks for Arduino core 3.x; the official PlatformIO platform ships 2.x. pioarduino refuses Python 3.15. |
| F-2 | F1 | `\t` and other control chars are not typeable; `keyName` accepts a single printable char or an exact NamedKey. Unknown modifier → `MODS_INVALID` (→ `bad_command`). | Matches the contract regexes (`type` = `0x20–0x7E` + `\n`, KeyName = NamedKey or one printable char). |
| F-3 | F1 | Touch report always carries contact count 1; release = same contact with tip and in-range cleared. | Linux `hid-multitouch` (Android) treats count 0 as a continuation packet; count 1 makes the release frame complete. |
| F-4 | F1 | Keyboard report includes a 1-byte LED output report. | iOS and Android expect a boot-style keyboard with an output report. |
| F-5 | F2 | Each mode advertises from its own static random address (derived from the BT MAC and the mode) and its own PnP product id (0x0100 + mode). Name suffix XXXX comes from the BT MAC (`…:F4:29` on this board → `PhoneBridge-F429-<M>`). | iOS caches the report map per device; a new name alone would not make a mode switch look like a new device. |
| F-6 | F2 | `connected()` is true only after the link is encrypted (`onAuthenticationComplete`). Connection changes are handed to the main loop via `BleHid::loop()`. | HID reports are only delivered on an encrypted link; NimBLE callbacks run on the host task. |
| F-7 | F2 | Appearance: Keyboard (0x03C1) in `touch`, Mouse (0x03C2) in `abs_mouse`/`rel_mouse`. | The plan says "appearance by mode (keyboard + pointer)". Android routes by report map, not appearance. |
| F-8 | F2 | Default `cpuX`/`cpuY` = 1000 counts per unit until `set_rel_calibration`. | Plan gives no default; X1 calibrates. |
| F-9 | F2 | The Pi cannot act as a test HID host: its CYW43455 shares the radio with its 2.4 GHz Wi-Fi (our only link to it) and drops BLE connection events (`0x3e`); SMP never completes. Pairing is checked on the phones (👤). | Measured 2026-11-12 with btmon. |
