# Bridge firmware (ESP32-S3)

PlatformIO project for the ESP32-S3 N16R8 bridge. Envs: `s3` (device) and `native` (host unit tests).

```
pio test -e native     # host tests (Unity)
pio run -e s3          # build; merged image: see "Flashing"
```

**Python note:** the pioarduino platform (Arduino core 3.3.x) refuses Python 3.15, which Homebrew's `pio` uses.
Run PlatformIO from a Python 3.14 venv instead:

```
uv venv -p python3.14 ~/.local/share/pio-py314
VIRTUAL_ENV=~/.local/share/pio-py314 uv pip install platformio==6.2.0
~/.local/share/pio-py314/bin/pio test -e native
```

Rulings made in this lane are in [`LEDGER.md`](LEDGER.md).
