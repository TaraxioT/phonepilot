# Decision: the product is called Phonepilot (2026-11-29)

Owner's decision, ahead of the public open-source release. Replaces the names from `2026-11-25-tappet.md`. Binding
wording: `docs/decisions/copy-glossary.md`, section "The names".

## The names

| Thing | Name people see | Was |
|---|---|---|
| The product, the website, the repo | **Phonepilot** | Tappet (2026-11-25), esp-auto |
| The phone app | **Phonepilot** ("the Phonepilot app" when the website is also meant) | Tappet, PhoneBridge |
| The Bluetooth accessory | **Phonepilot Keyboard** ("the Keyboard" after the first mention) | Tappet Keyboard, Clicker |

The rules from the first rename stay as they were, with the new words: "Tappet Keyboard" became "Phonepilot Keyboard",
"Tappet" became "Phonepilot".

## What changed

- **Everything people read**: the website, the Android and iPhone apps (iOS `CFBundleDisplayName` and the Android app
  label are "Phonepilot"), the server's error details, the AI's prompts and tool texts, the Keyboard's status page,
  setup hotspot (`Phonepilot-Setup`), portal title and token field, and the living docs and READMEs.
- **The iPhone app's name in Spotlight**: `IOS_APP_NAME` (`packages/core/src/bringUp.ts`) is "Phonepilot", the same as
  the iOS display name, because the hub opens the app by typing that name into Spotlight. An iPhone still running a
  build named Tappet needs the new build before the hub can open it that way.
- **The Bluetooth name, from firmware 0.3.7** (`BLE_NAME_FW`; LEDGER F-59): `Phonepilot Keyboard XXXX-<M>`, hello name
  `Phonepilot Keyboard XXXX`, status page `phonepilot-xxxx.local`, BLE manufacturer name `Phonepilot`. The
  advertisement has 18 bytes for the name and the firmware shortens a name that does not fit at its last space that
  fits; `Phonepilot Keyboard` is 19 bytes, so the Keyboard advertises just **`Phonepilot`** (`BLE_ADV_NAME`) until a
  phone connects and reads the full name.
- **Older Keyboards keep working**: every place that recognises a Keyboard by name (contracts `clickerIdFromName` and
  `isClickerBleName`, the server and website through them, Swift `ClickerBleName`, Kotlin `BleName`, iOS
  AccessorySetupKit's `NSAccessorySetupBluetoothNames`) accepts `Phonepilot Keyboard …`, `Tappet Keyboard …` (0.3.6),
  `Clicker-…` (0.3.0–0.3.5) and `PhoneBridge-…`, and both shortened advertised names (`Phonepilot`, `Tappet
  Keyboard`). The server shows each as "Phonepilot Keyboard F429", including names stored before this rename. Steps
  that point at the phone's own Bluetooth list name the form the Keyboard really has. Bonds are by address, so nothing
  is paired again.
- **The repo's own package names**: `@esp-auto/*` → `@phonepilot/*`; the root package is `phonepilot-workspace`
  (`phonepilot` is kept for a separate CLI package).
- **The local runner**: settings folder `~/.config/phonepilot` (runner.env, internal-token, chats.json), LaunchAgent
  `dev.phonepilot.runner`, log `~/Library/Logs/phonepilot-runner.log`, version string `phonepilot-runner/<v>`. An
  install from before keeps working untouched: while `~/.config/phonepilot` does not exist and `~/.config/esp-auto`
  does, the runner and `install-runner.sh` use the old folder. `install-runner.sh` boots out and deletes the old
  `com.scalexy.espauto.runner` LaunchAgent before loading the new one; `uninstall-runner.sh` removes both.

## What deliberately was not

Nothing that would make a phone or a Keyboard be linked, paired or set up again, and nothing tied to the current
deployment (renamed separately, if at all):

- the server address (`esp-auto.mathew.workers.dev`), `cloud/wrangler.jsonc` (Worker, D1 and R2 names and ids), the
  runner's `DEFAULT_HUB_BASE_URL`, apple-app-site-association and assetlinks;
- app ids, bundle ids, the team id, app groups, entitlements and signing (`com.scalexy.espauto.…`);
- the link scheme `phonebridge://`, error codes (`needs_clicker`, `bridge_offline`), contract and protocol field names,
  routes, Swift and Kotlin type names (`PhoneBridge…`, `Clicker…`), Xcode targets and folders, Kotlin packages
  (`pb.*`) and firmware env names;
- the contract fixtures `BridgeHello.v036` and `SerialSetupStatus.v036`, which record what 0.3.6 sends (`Tappet
  Keyboard F429`); 0.3.7's are `*.v037`;
- dated records (decisions, incidents, test reports, plans, prompts, `firmware/LEDGER.md` rows before F-59).
