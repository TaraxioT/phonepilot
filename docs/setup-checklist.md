# Setup checklist

Status of the items the plan needs from the user before Wave 1, checked 2026-11-11.
The spec and plan are unchanged; this file only records answers and access checks.

## Changed since 2026-11-11

- **The Phonepilot Keyboard** (called the Clicker until 2026-11-25, then the Tappet Keyboard until 2026-11-29) is the 01Space ESP32-S3-0.42OLED (4 MB flash,
  `pio run -e s3_4mb`), plugged into this Mac and flashed from it (`firmware/README.md`, `docs/ROLLBACK.md` §4). The ESP32-S3 N16R8 on the Pi below is the bench
  board (`pio run -e s3`); the Pi is still only a flashing and serial-log host.
- **The agent runs on this Mac** under your own `claude` login (`docs/local-runner.md`), not in a Cloudflare
  Container. Deploys no longer need Docker or a token with `containers` write, and there is no `ANTHROPIC_API_KEY`
  secret. Worker secrets: `INTERNAL_TOKEN`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` (`cloud/wrangler.jsonc`).
- **Android SDK** is installed (`~/Library/Android/sdk`, `apps/android/local.properties`).

## Phones

| | iPhone | Android |
|---|---|---|
| Model | iPhone 16 Pro (iPhone17,1), 128 GB | iQOO 11 (vivo model I2212) |
| OS | iOS 27.0.1 (build 24A446) | Android 16 (API 36), OriginOS 6, security patch 2026-04-01 |
| Screen | 1206×2622 (iPhone 16 Pro) | 1440×3200, density 600 (overridden to 540) |
| Use | Daily phone | Daily phone |
| USB to this Mac | Connected, paired, wired tunnel up | Connected, serial `10BD1605RL0001K` |
| Dev access | Developer Mode **on**; `devicectl` lists apps | USB debugging **on**, this Mac authorized; `adb shell` works |
| Status | ✅ Ready | ✅ Ready |

Setup notes for the iQOO: the Mac only saw it after it was plugged directly into the Mac
(not the hub) with USB mode set to File transfer, and the "Allow USB debugging?" prompt
accepted. OriginOS stops background apps aggressively; the Android app task (D1–D2) needs
battery "no restrictions" and autostart allowed for the MediaProjection service (👤 later).

Usage note: both are daily phones. The user asked to keep the plan's scope as it is
(spec assumption A2 is not narrowed). Nothing on either phone is changed without asking.

ADB is only for building and installing the Android app during development. At run
time the system still works without ADB, as the spec says.

## Apple signing

- Team: **ScaleXY Private Limited**, team ID `B2AA43A5CZ`, Admin role. Added to Xcode
  → Settings → Apple Accounts on 2026-11-11. The iPhone is one of the team's 5
  provisioned devices.
- Personal use only: Development signing with automatic provisioning. No App Store,
  TestFlight or distribution profiles.
- No ScaleXY "Apple Development" certificate in this Mac's keychain yet. Xcode creates
  one on the first device build with automatic signing (`-allowProvisioningUpdates`).
- Bundle IDs (more specific than a bare `com.scalexy` so they won't clash with other ScaleXY apps):

  | Use | ID |
  |---|---|
  | Bundle prefix (plan's `<bundle-prefix>`) | `com.scalexy.espauto` |
  | App (shown as Phonepilot; Xcode target `PhoneBridge`) | `com.scalexy.espauto.phonebridge` |
  | Broadcast Upload Extension | `com.scalexy.espauto.phonebridge.broadcast` |
  | App Group | `group.com.scalexy.espauto.phonebridge` |

## Mac tooling

| Tool | Status |
|---|---|
| Xcode 27.1, XcodeGen, Swift | ✅ |
| Node 26.5, pnpm 12.3, git | ✅ |
| Wrangler 4.114, logged in (token has `containers` write) | ✅ Deploy account chosen (see Cloudflare below) |
| PlatformIO Core 6.2.0 | ✅ installed today via Homebrew |
| adb (Homebrew `android-platform-tools`) | ✅ |
| Android Studio | ✅ SDK at `~/Library/Android/sdk` |
| Java (OpenJDK 21) | ✅ |

## ESP32-S3 board

Connected by USB to the Raspberry Pi (`ssh pi` → `pi.local`, user `pi`, Debian 13 aarch64).
The Pi is only a flashing and serial-log host for development. It plays no part when
the system runs, so the architecture is unchanged.

| | |
|---|---|
| Chip | ESP32-S3 (QFN56) rev v0.2, Wi-Fi + BLE 5, 240 MHz |
| Memory | 16 MB quad flash, 8 MB embedded PSRAM (matches N16R8) |
| Wi-Fi MAC | `80:65:99:a7:f4:28` (BLE name suffix comes from the BT MAC, confirm in F2) |
| USB on the Pi | CH343 USB-UART `1a86:55d3`, `/dev/serial/by-id/usb-1a86_USB_Single_Serial_5C82103943-if00` → `/dev/ttyACM0` |
| Tools on the Pi | `esptool` 5.6.0 (`~/.local/bin`); user `pi` is in `dialout`. No PlatformIO |

Checked with a read-only `esptool flash-id`, which resets the board but writes nothing.

Flashing route for lane F: build on the Mac with `pio run -e s3`, copy the merged image
to the Pi with `scp`, then run `esptool --port /dev/serial/by-id/usb-1a86_* write-flash 0x0 <merged>.bin`
there. Read serial logs on the Pi (for example `python3 -m serial.tools.miniterm`).
This makes "flash 👤" steps doable from here; the user only needs to press BOOT/RESET if
auto-reset ever fails.

## Cloudflare

- Deploy account: **George Mathew**, account ID `a22fe9411b81705409eb7cdf9be367e3`.
  The wrangler login can see several accounts, so set `account_id` in
  `cloud/wrangler.jsonc` (Task 0.1/C1) or `CLOUDFLARE_ACCOUNT_ID`.
- Workers Paid: confirmed indirectly. The account already runs Containers
  (`gamebox-verifier-agentcontainer`, `codex-cron-cloudflare-codexcontainer`), which only work
  on Paid. The OAuth token can't read billing subscriptions directly.
- workers.dev subdomain: `mathew.workers.dev`. D1 works on this account.

## Still open

- [x] iQOO 11: USB debugging visible to `adb devices`; Android version and screen recorded
- [x] ScaleXY team in Xcode; bundle IDs chosen
- [x] ESP32-S3 N16R8 reachable through the Pi
- [x] Android SDK installed through Android Studio
- [x] Cloudflare account for deploys (George Mathew), on Workers Paid
