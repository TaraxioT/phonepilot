# Lane F rulings ledger

Decisions made while implementing the firmware where the plan or contract left room. Newest last.

| # | Task | Ruling | Why |
|---|---|---|---|
| F-1 | setup | Platform = pioarduino `55.03.312-1` (Arduino core 3.3.12, ESP-IDF 5.5.5), run from a Python 3.14 venv. | The plan asks for Arduino core 3.x; the official PlatformIO platform ships 2.x. pioarduino refuses Python 3.15. |
| F-2 | F1 | `\t` and other control chars are not typeable; `keyName` accepts a single printable char or an exact NamedKey. Unknown modifier → `MODS_INVALID` (→ `bad_command`). | Matches the contract regexes (`type` = `0x20–0x7E` + `\n`, KeyName = NamedKey or one printable char). |
| F-3 | F1 | Touch report always carries contact count 1; release = same contact with tip and in-range cleared. | Linux `hid-multitouch` (Android) treats count 0 as a continuation packet; count 1 makes the release frame complete. |
| F-4 | F1 | Keyboard report includes a 1-byte LED output report. | iOS and Android expect a boot-style keyboard with an output report. |
