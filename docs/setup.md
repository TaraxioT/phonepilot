# Setting up by hand

`npx phonepilot` does all of this for you. This page lists what it does, so you can see what changes in your accounts,
do a step yourself, or fix one that went wrong. Commands run from your checkout.

## 1. The hub on Cloudflare

The wizard signs in twice in the browser: `npx cf auth login` (the Cloudflare CLI: domains and Access) and
`npx wrangler login` (uploads the Worker). It saves what it learns in `phonepilot.config.json` (git-ignored) and
writes the deploy settings to `cloud/wrangler.deploy.json` (git-ignored; generated from `cloud/wrangler.jsonc`).

| Resource | Default name | How |
|---|---|---|
| D1 database | `phonepilot` | `wrangler d1 create phonepilot` |
| R2 bucket (screenshots) | `phonepilot-frames` | `wrangler r2 bucket create phonepilot-frames` |
| Worker, Durable Objects, Workflow, cron | `phonepilot` | `wrangler deploy -c wrangler.deploy.json` |
| Custom domain | `phonepilot.<your domain>` | `routes: [{ pattern, custom_domain: true }]` in the deploy config |
| Access team | `<team>.cloudflareaccess.com` | Zero Trust → Settings, once per account |
| Access app "Phonepilot" | your hub's hostname | allow: the emails you list; login: one-time PIN |
| Access app "devices … (bypass)" | the paths below | bypass: everyone |

The bypass app covers the paths that phones, Keyboards and the AI runner call with their own tokens, plus the public
pairing page and its files: `/ws/*`, `/internal/*`, `/hooks/*`, `/app/*`, `/pair`, `/.well-known/assetlinks.json`,
`/.well-known/apple-app-site-association`, `/assets/*`, `/favicon.svg`, `/apple-touch-icon.png`,
`/manifest.webmanifest`, `/icon-192.png`, `/icon-512.png`. Everything else, including `/api/*`, needs the sign-in.

Worker secrets (uploaded with `wrangler deploy --secrets-file`, never written to the repo):

| Secret | Value |
|---|---|
| `INTERNAL_TOKEN` | 32 random bytes, base64url. Also in `~/.config/phonepilot/internal-token` (mode `0600`) for the AI runner |
| `ACCESS_TEAM_DOMAIN` | e.g. `myteam.cloudflareaccess.com` |
| `ACCESS_AUD` | The Access app's Application Audience (AUD) tag; several may be listed, comma-separated |

Worker variables (from `phonepilot.config.json`): `HUB_BASE_URL` (the hub's own https address), `APPLE_APP_IDS`
(`<TeamID>.<bundle prefix>.phonebridge`, for Universal Links), `ANDROID_PACKAGE` and `ANDROID_CERT_SHA256` (for App
Links). Then:

```sh
cd cloud
npx wrangler d1 migrations apply DB --remote -c wrangler.deploy.json
pnpm --filter @phonepilot/web build
npx wrangler deploy -c wrangler.deploy.json --secrets-file <secrets.json>
```

Redeploying restarts the hub's Durable Objects, which stops AI tasks that are running. `phonepilot deploy` checks D1
for running tasks first and asks.

## 2. The AI on your computer

```sh
claude auth login                                  # your Claude Pro/Max login; no API key
echo "HUB_BASE_URL=https://phonepilot.example.com" >> ~/.config/phonepilot/runner.env
pnpm --filter @phonepilot/agent install-runner     # macOS: a LaunchAgent (dev.phonepilot.runner)
tail -f ~/Library/Logs/phonepilot-runner.log       # look for "runner socket: connected"
```

On Linux the wizard writes a systemd user unit (`~/.config/systemd/user/phonepilot-runner.service`) instead. Without
either: `pnpm --filter @phonepilot/agent dev` runs it in the foreground. All settings: [local-runner.md](local-runner.md).

## 3. The Keyboard

On the website: **Add phone** → **Attach Phonepilot Keyboard** → **Set up over USB** (Chrome or Edge on a computer).
Pick the board in the browser's list. A blank board, or one on older firmware, gets the firmware installed right there
(esptool-js over Web Serial); then the website gives it your Wi-Fi and the hub's address. Without a computer nearby, the
Keyboard opens a `Phonepilot-Setup` hotspot instead.

Where the firmware comes from: CI builds it with PlatformIO and packs it into the `phonepilot` npm package
(`cli/scripts/firmware-images.mjs` writes `manifest.json` and the images); `phonepilot deploy` copies it into the
website, served at `/firmware/` behind the sign-in. It writes what `pio run -t upload` writes (bootloader `0x0`,
partition table `0x8000`, `boot_app0` `0xe000`, app `0x10000`) and never the settings area, so an update keeps the
Keyboard's Wi-Fi, hub key, Bluetooth pairings and unlock codes.

To build it yourself (changing the firmware), PlatformIO 6.2.0 on Python 3.10–3.14:

```sh
cd firmware
pio run -e s3_4mb -t upload --upload-port /dev/cu.usbmodemXXXX   # 01Space ESP32-S3 0.42" OLED
pio run -e s3     -t upload --upload-port /dev/cu.usbmodemXXXX   # ESP32-S3 DevKitC N16R8
```

## 4. The phone apps

**iPhone** (macOS + Xcode): put your signing in `apps/ios/Config/Local.xcconfig` (git-ignored):

```
DEVELOPMENT_TEAM = ABCDE12345
PP_BUNDLE_PREFIX = com.example.phonepilot
PP_HUB_HOST = phonepilot.example.com
```

then `cd apps/ios && xcodegen generate`, open `PhoneBridge.xcodeproj`, pick your iPhone and Run. A free personal team
can't use Associated Domains: build with `CODE_SIGN_ENTITLEMENTS=PhoneBridge/PhoneBridge-NoLinks.entitlements`.

**Android** (Android SDK + Java 17+):

```sh
cd apps/android
./gradlew :app:assembleDebug -Pphonepilot.applicationId=com.example.phonepilot -Pphonepilot.hubHost=phonepilot.example.com
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

For App Links, the hub needs the signing certificate's SHA-256 (`keytool -list -v -keystore ~/.android/debug.keystore
-storepass android`) in `ANDROID_CERT_SHA256`; the wizard does this and redeploys.

## Removing it

```sh
pnpm --filter @phonepilot/agent uninstall-runner      # the AI runner (keeps ~/.config/phonepilot)
cd cloud && npx wrangler delete -c wrangler.deploy.json
npx wrangler d1 delete phonepilot && npx wrangler r2 bucket delete phonepilot-frames
```

and delete the two Access applications in Zero Trust → Access → Applications.
