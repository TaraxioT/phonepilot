# Copy glossary (2026-11-14, renamed 2026-11-25)

One vocabulary for the computer (`web/`), the phone apps (`apps/android`, `apps/ios`) and the errors the server sends.
Source: `docs/prompts/2026-11-14-clarity-overhaul.md` ("UI words"), D-1 to D-16 in `2026-11-14-phones-first.md`, and the
"Words on screen" table in `design/system.md`.

## The names (owner's decision, 2026-11-25)

| Thing | Name people see | Was | Never say |
|---|---|---|---|
| The product, the website, the repo | **Tappet** | esp-auto | esp-auto |
| The phone app | **Tappet** ("the Tappet app" when the website is also in the sentence) | PhoneBridge | PhoneBridge |
| The Bluetooth accessory | **Tappet Keyboard** | Clicker | Clicker, board, bridge, ESP, dongle, hub |

Rules for the accessory's name:

- **Tappet Keyboard** in titles, buttons, status lines and the first mention on a screen: "Attach Tappet Keyboard", "No
  Tappet Keyboard", "Tappet Keyboard offline". With its id: "Tappet Keyboard F429".
- After that first mention, **the Keyboard** (capital K) is fine in running text and where space is tight: "Keep the
  Keyboard close to this phone.", "Keyboard on iQOO · Use it here".
- A sentence that names a button uses the button's exact name, also late in the sentence: "…open Tappet and choose
  Attach Tappet Keyboard."
- The phone's own keyboard is "the on-screen keyboard". Don't write a bare lower-case "keyboard" for either.
- Website and app share the name, so say where: "On your computer, open Tappet", "Open Tappet on iQOO", "the Tappet
  app".

**The Bluetooth name** (owner's decision, 2026-11-25: "the same name"): from firmware 0.3.6 the Keyboard's Bluetooth
name is `Tappet Keyboard F429-A` (`Tappet Keyboard XXXX-<M>`, M = the mode letter), and its status page is at
`tappet-f429.local`. Keyboards not updated yet still show `Clicker-F429-A` (0.3.0–0.3.5; older ones
`PhoneBridge-F429-A`) until they are updated. A step that points at the entry in the phone's own Bluetooth list shows
whichever name the Keyboard really has; where the words can't know, they name both ("listed as Tappet Keyboard…, or
Clicker-… if it isn't updated yet"). Before a phone has connected, a 0.3.6 Keyboard advertises only `Tappet Keyboard`,
without its id.

**What keeps its old name on purpose** (this rename is the names people see; nothing has to be linked or attached
again): the link scheme `phonebridge://`; app ids; package names (`@phonepilot/…`); the GitHub repo; the server address;
folders such as `~/.config/esp-auto`; error codes (`needs_clicker`), contract fields, routes, identifiers, comments, log
lines and test names. The accessory's own screen keeps showing only state words and its own Bluetooth name suffix
(`PAIR`, `3B9D-T`); its Wi-Fi setup hotspot is now `Tappet-Setup` and its local status page says "Tappet Keyboard". Why
and what a deeper rename would cost: `2026-11-25-tappet.md`.

## The five words

| Word | Means | Never say |
|---|---|---|
| **AI** | The thing that works on a phone for you. | agent, runner, model, bot |
| **Phone** | A phone (or iPhone) linked to your account. Use its own name ("iQOO") when you can. | device, rig, handset |
| **Tappet Keyboard** | The small Bluetooth accessory that taps and types on a phone. Use its name ("Tappet Keyboard F429") when you can; "the Keyboard" after the first mention. | Clicker, board, bridge, ESP, dongle, hub |
| **Task** | One thing you ask the AI to do on a phone. | run, job |
| **Routine** | A saved task that replays by hand, on a schedule or from another app. | recipe |

## Action phrases

| Phrase | Definition |
|---|---|
| **Add phone** | Link a phone to your account (computer: scan a code; phone: the Tappet app opens and links). |
| **Attach Tappet Keyboard** | Connect a Tappet Keyboard to a phone over Bluetooth. A phone has at most one Keyboard. |
| **Set up over USB** | Computer only: give a Tappet Keyboard that is plugged into the computer its Wi-Fi and get it online. The last step is still one tap on the phone, where Bluetooth asks to connect. |
| **Use it here** | Make this phone the one its Tappet Keyboard serves now. |
| **Detach** | Remove the Tappet Keyboard from a phone. The Keyboard stays paired, so attaching again is quick. |
| **Unlink this phone** | Phone side only: forget the link to your account. |
| **Stop** | End a task now. |

## Banned words and what to say

| Banned | Say |
|---|---|
| Clicker | Tappet Keyboard ("the Keyboard" after the first mention). Only a step that names the entry in the phone's own Bluetooth list of a Keyboard not updated to 0.3.6 shows the literal `Clicker-F429-A`. |
| PhoneBridge | Tappet ("the Tappet app" when the website is also meant) |
| esp-auto | Tappet |
| rig, device, handset | phone (or the Tappet Keyboard, when it is the Keyboard) |
| board, bridge, hub, ESP, dongle | Tappet Keyboard |
| runner, agent | the AI ("Start the AI on your Mac") |
| recipe | routine |
| run (noun) | task |
| token | key (only for the Routines webhook key); otherwise say nothing, the user never sees it |
| pointer mode, touch, abs_mouse, "mouse" | nothing; say "for this iPhone" |
| bond, pair (as our own action) | attach. "Pair" is allowed only when it is the name of an Android button the user must tap, or in "pairing mode" (below) |
| server | Tappet (or the host name in a link confirmation) |
| IDs (`ph_…`, `rig_…`, run ids, `v3`) | the name ("iQOO", "Tappet Keyboard F429", "Morning check") |
| broadcast, accessibility service | "Let the AI see the screen" / "Show screen to the AI". The OS's own words are allowed only in the step that opens that OS screen ("Start Broadcast", "Settings → Accessibility → Tappet") |
| keyboard (bare, lower case) | "the Keyboard" for the accessory, "the on-screen keyboard" for the phone's own |

Error codes (`needs_clicker`, `bridge_offline`, `runner_offline`, …), contract fields, identifiers, log lines and
comments keep their names. They are not UI.

## Tone

- Short, plain, active voice. Sentence case. A status line has no full stop; a sentence has one.
- Say what happened, then what to do: "The Tappet Keyboard is offline. Check that it is plugged in and on Wi-Fi, then
  try again."
- Never blame the user. Never show a code, a status number or a raw server message.
- Name things by name, not by id. A version number ("0.3.0") is fine.
- One verb per button. Buttons name the action ("Attach Tappet Keyboard", "Use it here"), not the screen.
- Server error details are written for people the same way: the `error` code stays the same, the `detail` is the sentence.

## Canonical strings

| Moment | String | Where |
|---|---|---|
| Add phone (computer sheet) | "Scan with the phone's camera" / "Tappet opens and links by itself. On an iPhone, tap Open in Tappet." | `web` AddPhoneSheet, `/pair` |
| Add phone (waiting) | "Waiting for the phone to scan the code" | web sidebar row |
| Add phone (phone, Android) | "Link this phone" / "On your computer, open Tappet and choose Add phone. Then scan the code with this phone's camera and tap the link." | Android SetupScreens |
| Add phone (phone, iPhone) | "Link this iPhone" / "On the computer, open Tappet and choose Add phone. Point this iPhone's Camera at the code, then tap Open in Tappet." | iOS PairView |
| Link to another Tappet | "Link this phone to <host>?" (Android) / "Link this iPhone to a different Tappet?" (iOS) and "Only continue if it's your own Tappet." | Android MainActivity, iOS App |
| Setup step `linked` | "Linked to Tappet" ("Linked as <name>" once done) | all |
| Setup step `screen` | "AI can see the screen"; action "Let the AI see the screen" (Android) / "Show screen to the AI" (iPhone) | all |
| Setup step `permissions` | Android "Notifications on"; iPhone "AssistiveTouch on" (action "Turn on AssistiveTouch") | all |
| Setup step `clicker_found` | "Tappet Keyboard found" (working: "Looking for a Tappet Keyboard nearby…") | Android, web |
| Setup step `clicker_connected` | "Tappet Keyboard connected" ("Tap Pair when Android asks…" / "Pick your Tappet Keyboard in the list iOS shows.") | all |
| Setup step `clicker_wifi` | "Tappet Keyboard on Wi-Fi" ("Choose the Wi-Fi network for the Tappet Keyboard") | all |
| Setup step `clicker_online` | "Tappet Keyboard online" ("The Tappet Keyboard is connecting to Tappet…") | all |
| Setup step `test_tap` | "Test tap" ("Don't touch the screen. The Tappet Keyboard taps the target.") | all |
| Setup step `ready` | "Ready" ("Ready. The AI can tap and type on this phone.") | all |
| Attach Tappet Keyboard: none | "No Tappet Keyboard" row; "Attach a Tappet Keyboard so the AI can tap and type on this phone." | all |
| Attach Tappet Keyboard: finish | "Finish attaching the Tappet Keyboard" (web: "Finish attaching on the phone") | all |
| Attach Tappet Keyboard: over USB (computer) | Button "Set up over USB"; "This computer puts the Tappet Keyboard on Wi-Fi and gets it online. The last step is one tap on <phone>, where Bluetooth asks to connect."; start "Plug the Tappet Keyboard into this computer with a USB cable. Then choose it in the list your browser shows." | web AttachSheet, Tappet Keyboard card |
| Attach Tappet Keyboard: browser without USB | "This browser can't reach a Tappet Keyboard over USB. Use Chrome or Edge on a computer, or finish on the phone: open Tappet on <phone> and tap Attach Tappet Keyboard." (the button keeps its full name) | web |
| Attach Tappet Keyboard: no answer over USB (wrong socket, or older than 0.3.4) | "The Tappet Keyboard didn't answer. If it has two USB sockets, try the other one. If it still doesn't answer, it needs an update before a computer can set it up: finish on the phone instead. Open Tappet on <phone> and tap Attach Tappet Keyboard." | web |
| Attach Tappet Keyboard: cable pulled | "The Tappet Keyboard was unplugged. Plug it in again, then connect again." | web |
| Attach Tappet Keyboard: pairing mode from the computer | "The Tappet Keyboard is in pairing mode for 2 minutes." / button "Turn on pairing mode again" | web |
| Attach Tappet Keyboard: the computer can do it too | "You can also set this Tappet Keyboard up on the computer: plug it in with a USB cable, open Tappet and choose Attach Tappet Keyboard." | Android, iOS (Wi-Fi step, a failed Wi-Fi or online step) |
| Attach Tappet Keyboard: iPhone can't give Wi-Fi | "This iPhone can't give this Tappet Keyboard its Wi-Fi. Set it up on the computer: plug it in with a USB cable, open Tappet and choose Attach Tappet Keyboard." | iOS |
| Attach Tappet Keyboard: finish on the phone (started on the computer) | "The computer attached a Tappet Keyboard to this iPhone. Finish attaching it here." The phone also does Wi-Fi and "online" when the Keyboard still needs them. | iOS, Android |
| Attach Tappet Keyboard: looking | "Looking for a Tappet Keyboard nearby…" | Android, iOS |
| Attach Tappet Keyboard: connected | "Attached · connected" | Android, iOS |
| Attach Tappet Keyboard: not connected | "Attached · not connected. Keep it close to this phone." | Android, iOS |
| Attach Tappet Keyboard: iPhone Settings step | "Open Settings → Bluetooth and tap <Bluetooth name>. Then come back. This step ticks by itself once the Tappet Keyboard is connected." `<Bluetooth name>` is the literal name the iPhone lists: `Tappet Keyboard F429-A` from firmware 0.3.6, `Clicker-F429-A` on a Keyboard not updated yet. | iOS AttachSheet |
| Use it here | Row "Tappet Keyboard on <phone>" (where space is tight: "Keyboard on <phone>") with button **Use it here**; busy "Switching to this phone…" | all |
| Use it here refused (task) | "A task is using this Tappet Keyboard. Stop it or wait for it to finish." | cloud, web, Android, iOS |
| Detach | "Detach the Tappet Keyboard?" / "The AI can't tap on this phone until you attach a Tappet Keyboard again. The Keyboard stays paired, so that's quick." | web, Android, iOS |
| `needs_clicker` banner | "Attach a Tappet Keyboard so the AI can work on this phone." | cloud, web composer and errors, phones |
| Tappet Keyboard offline | "The Tappet Keyboard is offline. Check that it is plugged in and on Wi-Fi, then try again." (status line: "Tappet Keyboard offline") | cloud, web, phones, AI summary |
| Phone offline | "The phone isn't connected. Open Tappet on it." (status line: "Offline · seen 10:42") | cloud, web |
| Removed phone | "This phone was removed. Scan a new code to link it again." | Android, iOS |
| Update the Tappet Keyboard | "Update the Tappet Keyboard to 0.3.0 to switch between two iPhones (or two Android phones)." | cloud, web, phones |
| AI not running | "The AI isn't running on your computer. Start the AI on your Mac, then try again." | cloud, web |
| Tasks paused | "Tasks are paused on the computer. Resume them there, then try again." | phones |
| Task done | "Done · 5 steps · 42 s" | web header |
| Task failed | "Stopped" header, "The AI couldn't finish this task." | web |
| Task stopped by the user | "Stopped by you" (summary: "You stopped this task.") | web, AI |
| AI lost the task | "The AI restarted and lost this task, so it didn't finish. Send it again." | cloud, agent |
| Routine done / failed | "Routine "<name>" finished (N steps)" / "Routine stopped at step N: <reason>" | cloud |
| Desktop app | "Desktop app coming soon." | web Settings |
| The Tappet Keyboard's status page | Title "Tappet Keyboard status", heading "Tappet Keyboard", the line under it starts with its Bluetooth name (`Tappet Keyboard F429-A` from 0.3.6, `Clicker-F429-A` before); "Tappet Keyboard not reachable" | firmware `StatusPage` |
| The Tappet Keyboard's Wi-Fi setup hotspot (fallback) | Network `Tappet-Setup`, page title "Tappet Keyboard" | firmware `Provisioning` |

## Left as is on purpose

- The old names stay only where changing them would make someone link or attach again, or where people never see
  them: the `phonebridge://` scheme, app ids, package names, the repo, the server address, folders, error codes, contract fields,
  identifiers, comments, log lines and test names (list above, under "The names").
- **Webhook** and the webhook **key** on Routines: that card is for people wiring another service, and "key" is the
  plain word for the secret. The curl example shows the URL path (`/hooks/recipes/…`) because the path is the API.
- The simulator's dev panel (`web/src/mocks`) keeps developer wording but shows no ids.
- **Pairing mode** is allowed only as the name of the Tappet Keyboard's own mode: one press of the Keyboard's button
  turns it on, its screen shows **PAIR** and the Keyboard accepts a new phone for 120 s (`firmware/LEDGER.md` F-50).
  Our own action is still "attach", never "pair": "Press the Tappet Keyboard's button once to put it in pairing mode,
  then attach it."
- OS words inside OS steps: "Start Broadcast", "Settings → Accessibility → Touch → AssistiveTouch", "Pair", "Nearby
  devices" (the Android permission's own name).
- **USB** and "USB cable": the plain words for how the computer reaches a Tappet Keyboard. Never "serial" or "port".
- Technical setup lines about Wi-Fi ("2.4 GHz", "WPA2") because the Tappet Keyboard really needs them.
- The fallback Wi-Fi setup page's own field names ("Server origin", "Rig ID") and the status page's rows ("Server",
  "Rig", "Pointer mode"): bench tools for whoever builds the Keyboard, not part of the product's screens.
