<div align="center">

# Phonepilot

**Leave your phones at home. Use them from anywhere, by hand or with AI.**

[![npm](https://img.shields.io/npm/v/phonepilot?color=5eead4&label=npx%20phonepilot)](https://www.npmjs.com/package/phonepilot)
[![License: MIT](https://img.shields.io/badge/license-MIT-a78bfa)](LICENSE)

</div>

Phonepilot turns a real phone (iPhone or Android) into one you can drive from a browser, or hand to Claude, from
anywhere. Each phone sits at home on a **Phonepilot Keyboard**: a ~$10 ESP32-S3 board the phone sees as an ordinary
Bluetooth keyboard and mouse. The phone shares its screen with **your own hub on Cloudflare**, and **Claude runs on your
computer** under your own Claude plan: it looks at the screen, then taps, types and swipes through the Keyboard.

- **Real phones, real apps.** No emulators, jailbreak or root, and no ADB at run time: the phone is driven the way
  you drive it, through touches and keys.
- **Nobody needs to be there.** The hub wakes the phone, types its unlock code through the Keyboard and starts
  screen sharing by itself.
- **You own all of it.** The hub is a Worker on your Cloudflare account, behind a sign-in page only you can pass.
  Your Claude login never leaves your computer, and no API key is involved.

## Quick start

```sh
npx phonepilot
```

The setup wizard checks your computer, signs you in to Cloudflare in the browser, asks which of your domains the hub
should live on (for example `phonepilot.example.com`, or a free `workers.dev` address), and then:

1. creates the database and storage, deploys the hub, and puts Cloudflare Access (an emailed one-time code) in front of
   the website;
2. installs the AI on your computer as a background service, connected to the hub;
3. sets up the Keyboard: the website installs its firmware over USB (Chrome or Edge), with nothing to install on your
   computer;
4. builds the iPhone and/or Android app with your own signing and installs it on your phone.

Every step can be run again on its own, and finished steps are remembered:

| Command | What it does |
|---|---|
| `npx phonepilot` | The whole guided setup |
| `npx phonepilot doctor` | What this computer has, and what's missing |
| `npx phonepilot deploy` | Rebuild and redeploy the hub (checks first that no AI task is running) |
| `npx phonepilot runner [install\|restart\|logs\|status\|uninstall]` | The AI on this computer |
| `npx phonepilot keyboard` | Put the firmware on a Keyboard (from the website, or built from source) |
| `npx phonepilot iphone` / `android` | Build and install a phone app |
| `npx phonepilot status` | Where everything stands |

Run it outside a checkout and it offers to download Phonepilot first; inside one (`git clone` this repository), it uses
that checkout.

## What you need

| | |
|---|---|
| **A computer** | macOS (everything) or Linux (everything except the iPhone app, which needs Xcode). Node.js 22+ and git. It runs the AI, so it should stay on and online. |
| **Cloudflare** | A Cloudflare account. A domain on Cloudflare is optional: without one the hub gets a free `workers.dev` address. The hub streams screen frames through Durable Objects, so plan on [Workers Paid](https://developers.cloudflare.com/workers/platform/pricing/) ($5/month) for daily use. R2 has to be turned on once (free tier; Cloudflare asks for a payment method). Access is free for up to 50 people. |
| **Claude** | A Claude Pro or Max plan, and [Claude Code](https://claude.com/claude-code) (the wizard can install it). Tasks count against your plan's usage limits. |
| **A Keyboard per phone** | An ESP32-S3 board and a USB data cable. Reference board: the 01Space ESP32-S3 0.42" OLED. An ESP32-S3 DevKitC (N16R8) works too. One Keyboard can serve two phones. |
| **Phones** | iPhone on iOS 18+, Android 10+. |
| **For the iPhone app** | Xcode and an Apple developer account. A paid membership lets pairing links open the app directly; a free personal team works, but its builds expire after 7 days. |
| **For the Android app** | The Android SDK (Android Studio) and Java 17+. |

## How it works

```mermaid
flowchart LR
  you["You, anywhere<br/>(browser)"] -- "Cloudflare Access" --> hub
  subgraph cf["Your Cloudflare account"]
    hub["Hub: Worker + Durable Objects<br/>D1 · R2 · Workflows"]
  end
  subgraph home["At home"]
    phone["Phone<br/>Phonepilot app shares the screen"]
    kb["Phonepilot Keyboard<br/>ESP32-S3, Bluetooth HID"]
  end
  subgraph mac["Your computer"]
    ai["AI runner<br/>Claude Agent SDK, your Claude login"]
  end
  phone -- "screen frames (WebSocket)" --> hub
  hub -- "taps, keys, swipes (Wi-Fi WebSocket)" --> kb
  kb -- "Bluetooth keyboard + mouse" --> phone
  ai -- "one outbound WebSocket + HTTPS" --> hub
```

- **The hub** (`cloud/`) is one Cloudflare Worker. It serves the website (`web/`), keeps a live connection to every
  phone app and Keyboard through Durable Objects, stores phones, tasks and routines in D1 and screenshots in R2, and
  replays saved routines on a schedule with Workflows.
- **The Keyboard** (`firmware/`) joins your Wi-Fi, connects to the hub, and turns its commands into Bluetooth HID
  reports: absolute touches, key presses, swipes. It also keeps each phone's unlock code so it can type it when nobody
  is home (the code is never sent back out).
- **The phone apps** (`apps/ios`, `apps/android`) share the screen (ReplayKit / MediaProjection) and report the
  phone's state. They never control the phone themselves; the Keyboard does.
- **The AI runner** (`agent/`) runs the Claude Agent SDK on your computer. It holds one outbound connection to the hub,
  takes tasks from it, and drives the phone with phone tools (look, tap, type, swipe, open app, wake, unlock). It runs
  under your `claude` login; the hub never sees a Claude credential.

### Security model

- The website and its API sit behind **Cloudflare Access**: only the emails you list can sign in, and the Worker checks
  the Access token on every request.
- Phones, Keyboards and the AI runner skip Access and use their own **tokens** instead: one per phone, one per Keyboard,
  and an internal token for the runner (generated at setup, kept in `~/.config/phonepilot/internal-token`, `0600`).
- **Unlock codes** live only on the Keyboard. The AI can ask the hub to unlock a phone but never sees the code.
- The AI has the phone tools plus read-only web search. It has no shell, no file access and none of your connectors.

## Repository

| Path | What |
|---|---|
| [`cli/`](cli) | The `phonepilot` setup CLI (published to npm) |
| [`cloud/`](cloud) | The hub: Cloudflare Worker, Durable Objects, D1 migrations |
| [`web/`](web) | The website: React, served by the hub |
| [`agent/`](agent) | The AI runner (Claude Agent SDK) and its phone tools |
| [`firmware/`](firmware) | Keyboard firmware for the ESP32-S3 (PlatformIO) |
| [`apps/ios`](apps/ios), [`apps/android`](apps/android) | The phone apps |
| [`contracts/`](contracts) | Every message between the parts, as zod schemas with fixtures |
| [`packages/core`](packages/core) | Logic shared by the hub and the AI (wake, unlock, bring-up sequences) |
| [`tools/sim`](tools/sim) | A simulated phone and Keyboard for end-to-end tests |
| [`docs/`](docs) | How the parts work, and the decisions behind them |

## Development

```sh
pnpm install
pnpm test          # contracts, core, hub, AI runner, website, CLI
pnpm typecheck
pnpm --filter @phonepilot/web dev     # the website with a built-in simulator, no hardware needed
```

Firmware: `cd firmware && pio test -e native`. iPhone: `cd apps/ios/PhoneBridgeKit && swift test`. Android:
`cd apps/android && ./gradlew :core:test`. See [`docs/conventions.md`](docs/conventions.md) before changing a
contract.

## Status

Phonepilot is young. It is used daily on an iPhone 16 Pro (iOS 27) and an Android 16 phone. Unattended wake, unlock
and screen-share start are proven on iPhone; on Android they are built but not yet tested on a real phone. Expect rough
edges, and please open an issue when you hit one.

Known limits: apps that block screen capture show a black screen to the AI and to you; the computer running the AI must
stay on and awake; and a phone the Keyboard can't reach over Bluetooth (out of range, Bluetooth off) can't be woken.

## License

[MIT](LICENSE)
