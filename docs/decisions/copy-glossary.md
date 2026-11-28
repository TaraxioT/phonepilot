# Copy glossary (2026-11-14, renamed 2026-11-25 and 2026-11-29)

One vocabulary for the computer (`web/`), the phone apps (`apps/android`, `apps/ios`) and the errors the server sends.
Source: `docs/prompts/2026-11-14-clarity-overhaul.md` ("UI words"), D-1 to D-16 in `2026-11-14-phones-first.md`, and the
"Words on screen" table in `design/system.md`.

## The names (owner's decision, 2026-11-29)

| Thing | Name people see | Was | Never say |
|---|---|---|---|
| The product, the website, the repo | **Phonepilot** | Tappet (2026-11-25 to 2026-11-29), esp-auto | Tappet, esp-auto |
| The phone app | **Phonepilot** ("the Phonepilot app" when the website is also in the sentence) | Tappet, PhoneBridge | Tappet, PhoneBridge |
| The Bluetooth accessory | **Phonepilot Keyboard** | Tappet Keyboard, Clicker | Tappet Keyboard, Clicker, board, bridge, ESP, dongle, hub |

Rules for the accessory's name:

- **Phonepilot Keyboard** in titles, buttons, status lines and the first mention on a screen: "Attach Phonepilot
  Keyboard", "No Phonepilot Keyboard", "Phonepilot Keyboard offline". With its id: "Phonepilot Keyboard F429".
- After that first mention, **the Keyboard** (capital K) is fine in running text and where space is tight: "Keep the
  Keyboard close to this phone.", "Keyboard on iQOO · Use it here".
- A sentence that names a button uses the button's exact name, also late in the sentence: "…open Phonepilot and choose
  Attach Phonepilot Keyboard."
- The phone's own keyboard is "the on-screen keyboard". Don't write a bare lower-case "keyboard" for either.
- Website and app share the name, so say where: "On your computer, open Phonepilot", "Open Phonepilot on iQOO", "the
  Phonepilot app".

**The Bluetooth name**: from firmware 0.3.7 the Keyboard's Bluetooth name is `Phonepilot Keyboard F429-A`
(`Phonepilot Keyboard XXXX-<M>`, M = the mode letter), and its status page is at `phonepilot-f429.local`. Keyboards not
updated yet still show their older name until they are updated: `Tappet Keyboard F429-A` (0.3.6, status page
`tappet-f429.local`), `Clicker-F429-A` (0.3.0–0.3.5) or `PhoneBridge-F429-A` (older). A step that points at the entry in
the phone's own Bluetooth list shows whichever name the Keyboard really has; where the words can't know, they name every
form ("listed as Phonepilot Keyboard…, or Tappet Keyboard… or Clicker-… if it isn't updated yet"). Before a phone has
connected, a 0.3.7 Keyboard advertises only `Phonepilot` (a 0.3.6 one `Tappet Keyboard`), without its id: the
advertisement has no room for more.

**What keeps its old name on purpose** (this rename is the names people see and the repo's own package names; nothing
has to be linked or attached again): the link scheme `phonebridge://`; app ids, bundle ids and app groups
(`com.scalexy.espauto.…`); the server address and the Worker, database and bucket names; error codes (`needs_clicker`),
contract fields, routes, Swift and Kotlin type names (`PhoneBridge…`, `Clicker…`), Xcode targets, Kotlin packages and
firmware env names. The runner's settings folder is now `~/.config/phonepilot`, and an install that only has
`~/.config/esp-auto` keeps using that one. The accessory's own screen keeps showing only state words and its own
Bluetooth name suffix (`PAIR`, `3B9D-T`); its Wi-Fi setup hotspot is `Phonepilot-Setup` and its local status page says
"Phonepilot Keyboard". The record: `2026-11-29-phonepilot.md` (and, for the first rename, `2026-11-25-tappet.md`).

## The five words

| Word | Means | Never say |
|---|---|---|
| **AI** | The thing that works on a phone for you. | agent, runner, model, bot |
| **Phone** | A phone (or iPhone) linked to your account. Use its own name ("iQOO") when you can. | device, rig, handset |
| **Phonepilot Keyboard** | The small Bluetooth accessory that taps and types on a phone. Use its name ("Phonepilot Keyboard F429") when you can; "the Keyboard" after the first mention. | Clicker, board, bridge, ESP, dongle, hub |
| **Task** | One thing you ask the AI to do on a phone. | run, job |
| **Routine** | A saved task that replays by hand, on a schedule or from another app. | recipe |

## Action phrases

| Phrase | Definition |
|---|---|
| **Add phone** | Link a phone to your account (computer: scan a code; phone: the Phonepilot app opens and links). |
| **Attach Phonepilot Keyboard** | Connect a Phonepilot Keyboard to a phone over Bluetooth. A phone has at most one Keyboard. |
| **Set up over USB** | Computer only: give a Phonepilot Keyboard that is plugged into the computer its Wi-Fi and get it online. The last step is still one tap on the phone, where Bluetooth asks to connect. |
| **Use it here** | Make this phone the one its Phonepilot Keyboard serves now. |
| **Detach** | Remove the Phonepilot Keyboard from a phone. The Keyboard stays paired, so attaching again is quick. |
| **Unlink this phone** | Phone side only: forget the link to your account. |
| **Stop** | End a task now. |

## Banned words and what to say

| Banned | Say |
|---|---|
| Tappet Keyboard, Clicker | Phonepilot Keyboard ("the Keyboard" after the first mention). Only a step that names the entry in the phone's own Bluetooth list of a Keyboard not updated to 0.3.7 shows its literal older name (`Tappet Keyboard F429-A`, `Clicker-F429-A`). |
| Tappet | Phonepilot ("the Phonepilot app" when the website is also meant) |
| PhoneBridge | Phonepilot ("the Phonepilot app" when the website is also meant) |
| esp-auto | Phonepilot |
| rig, device, handset | phone (or the Phonepilot Keyboard, when it is the Keyboard) |
| board, bridge, hub, ESP, dongle | Phonepilot Keyboard |
| runner, agent | the AI ("Start the AI on your Mac") |
| recipe | routine |
| run (noun) | task |
| token | key (only for the Routines webhook key); otherwise say nothing, the user never sees it |
| pointer mode, touch, abs_mouse, "mouse" | nothing; say "for this iPhone" |
| bond, pair (as our own action) | attach. "Pair" is allowed only when it is the name of an Android button the user must tap, or in "pairing mode" (below) |
| server | Phonepilot (or the host name in a link confirmation) |
| IDs (`ph_…`, `rig_…`, run ids, `v3`) | the name ("iQOO", "Phonepilot Keyboard F429", "Morning check") |
| broadcast, accessibility service | "Let the AI see the screen" / "Show screen to the AI". The OS's own words are allowed only in the step that opens that OS screen ("Start Broadcast", "Settings → Accessibility → Phonepilot") |
| keyboard (bare, lower case) | "the Keyboard" for the accessory, "the on-screen keyboard" for the phone's own |

Error codes (`needs_clicker`, `bridge_offline`, `runner_offline`, …), contract fields, identifiers, log lines and
comments keep their names. They are not UI.

## Tone

- Short, plain, active voice. Sentence case. A status line has no full stop; a sentence has one.
- Say what happened, then what to do: "The Phonepilot Keyboard is offline. Check that it is plugged in and on Wi-Fi, then
  try again."
- Never blame the user. Never show a code, a status number or a raw server message.
- Name things by name, not by id. A version number ("0.3.0") is fine.
- One verb per button. Buttons name the action ("Attach Phonepilot Keyboard", "Use it here"), not the screen.
- Server error details are written for people the same way: the `error` code stays the same, the `detail` is the sentence.

## Canonical strings

| Moment | String | Where |
|---|---|---|
| Add phone (computer sheet) | "Scan with the phone's camera" / "Phonepilot opens and links by itself. On an iPhone, tap Open in Phonepilot." | `web` AddPhoneSheet, `/pair` |
| Add phone (waiting) | "Waiting for the phone to scan the code" | web sidebar row |
| Add phone (phone, Android) | "Link this phone" / "On your computer, open Phonepilot and choose Add phone. Then scan the code with this phone's camera and tap the link." | Android SetupScreens |
| Add phone (phone, iPhone) | "Link this iPhone" / "On the computer, open Phonepilot and choose Add phone. Point this iPhone's Camera at the code, then tap Open in Phonepilot." | iOS PairView |
| Link to another Phonepilot | "Link this phone to <host>?" (Android) / "Link this iPhone to a different Phonepilot?" (iOS) and "Only continue if it's your own Phonepilot." | Android MainActivity, iOS App |
| Setup step `linked` | "Linked to Phonepilot" ("Linked as <name>" once done) | all |
| Setup step `screen` | "AI can see the screen"; action "Let the AI see the screen" (Android) / "Show screen to the AI" (iPhone) | all |
| Setup step `permissions` | Android "Notifications on"; iPhone "AssistiveTouch on" (action "Turn on AssistiveTouch") | all |
| Setup step `clicker_found` | "Phonepilot Keyboard found" (working: "Looking for a Phonepilot Keyboard nearby…") | Android, web |
| Setup step `clicker_connected` | "Phonepilot Keyboard connected" ("Tap Pair when Android asks…" / "Pick your Phonepilot Keyboard in the list iOS shows.") | all |
| Setup step `clicker_wifi` | "Phonepilot Keyboard on Wi-Fi" ("Choose the Wi-Fi network for the Phonepilot Keyboard") | all |
| Setup step `clicker_online` | "Phonepilot Keyboard online" ("The Phonepilot Keyboard is connecting to Phonepilot…") | all |
| Setup step `test_tap` | "Test tap" ("Don't touch the screen. The Phonepilot Keyboard taps the target.") | all |
| Setup step `ready` | "Ready" ("Ready. The AI can tap and type on this phone.") | all |
| Attach Phonepilot Keyboard: none | "No Phonepilot Keyboard" row; "Attach a Phonepilot Keyboard so the AI can tap and type on this phone." | all |
| Attach Phonepilot Keyboard: finish | "Finish attaching the Phonepilot Keyboard" (web: "Finish attaching on the phone") | all |
| Attach Phonepilot Keyboard: over USB (computer) | Button "Set up over USB"; "This computer puts the Phonepilot Keyboard on Wi-Fi and gets it online. The last step is one tap on <phone>, where Bluetooth asks to connect."; start "Plug the Phonepilot Keyboard into this computer with a USB cable. Then choose it in the list your browser shows." | web AttachSheet, Phonepilot Keyboard card |
| Attach Phonepilot Keyboard: browser without USB | "This browser can't reach a Phonepilot Keyboard over USB. Use Chrome or Edge on a computer, or finish on the phone: open Phonepilot on <phone> and tap Attach Phonepilot Keyboard." (the button keeps its full name) | web |
| Attach Phonepilot Keyboard: no answer over USB (wrong socket, or older than 0.3.4) | "The Phonepilot Keyboard didn't answer. If it has two USB sockets, try the other one. If it still doesn't answer, it needs an update before a computer can set it up: finish on the phone instead. Open Phonepilot on <phone> and tap Attach Phonepilot Keyboard." | web |
| Attach Phonepilot Keyboard: cable pulled | "The Phonepilot Keyboard was unplugged. Plug it in again, then connect again." | web |
| Attach Phonepilot Keyboard: pairing mode from the computer | "The Phonepilot Keyboard is in pairing mode for 2 minutes." / button "Turn on pairing mode again" | web |
| Attach Phonepilot Keyboard: the computer can do it too | "You can also set this Phonepilot Keyboard up on the computer: plug it in with a USB cable, open Phonepilot and choose Attach Phonepilot Keyboard." | Android, iOS (Wi-Fi step, a failed Wi-Fi or online step) |
| Attach Phonepilot Keyboard: iPhone can't give Wi-Fi | "This iPhone can't give this Phonepilot Keyboard its Wi-Fi. Set it up on the computer: plug it in with a USB cable, open Phonepilot and choose Attach Phonepilot Keyboard." | iOS |
| Attach Phonepilot Keyboard: finish on the phone (started on the computer) | "The computer attached a Phonepilot Keyboard to this iPhone. Finish attaching it here." The phone also does Wi-Fi and "online" when the Keyboard still needs them. | iOS, Android |
| Attach Phonepilot Keyboard: looking | "Looking for a Phonepilot Keyboard nearby…" | Android, iOS |
| Attach Phonepilot Keyboard: connected | "Attached · connected" | Android, iOS |
| Attach Phonepilot Keyboard: not connected | "Attached · not connected. Keep it close to this phone." | Android, iOS |
| Attach Phonepilot Keyboard: iPhone Settings step | "Open Settings → Bluetooth and tap <Bluetooth name>. Then come back. This step ticks by itself once the Phonepilot Keyboard is connected." `<Bluetooth name>` is the literal name the iPhone lists: `Phonepilot Keyboard F429-A` from firmware 0.3.7, `Tappet Keyboard F429-A` (0.3.6) or `Clicker-F429-A` on a Keyboard not updated yet; the app adds "iOS may still list it under an old name, …" for a renamed one. | iOS AttachSheet |
| Use it here | Row "Phonepilot Keyboard on <phone>" (where space is tight: "Keyboard on <phone>") with button **Use it here**; busy "Switching to this phone…" | all |
| Use it here refused (task) | "A task is using this Phonepilot Keyboard. Stop it or wait for it to finish." | cloud, web, Android, iOS |
| Detach | "Detach the Phonepilot Keyboard?" / "The AI can't tap on this phone until you attach a Phonepilot Keyboard again. The Keyboard stays paired, so that's quick." | web, Android, iOS |
| `needs_clicker` banner | "Attach a Phonepilot Keyboard so the AI can work on this phone." | cloud, web composer and errors, phones |
| Phonepilot Keyboard offline | "The Phonepilot Keyboard is offline. Check that it is plugged in and on Wi-Fi, then try again." (status line: "Phonepilot Keyboard offline") | cloud, web, phones, AI summary |
| Phone offline | "The phone isn't connected. Open Phonepilot on it." (status line: "Offline · seen 10:42") | cloud, web |
| Removed phone | "This phone was removed. Scan a new code to link it again." | Android, iOS |
| Update the Phonepilot Keyboard | "Update the Phonepilot Keyboard to 0.3.0 to switch between two iPhones (or two Android phones)." | cloud, web, phones |
| AI not running | "The AI isn't running on your computer. Start the AI on your Mac, then try again." | cloud, web |
| Tasks paused | "Tasks are paused on the computer. Resume them there, then try again." | phones |
| Task done | "Done · 5 steps · 42 s" | web header |
| Task failed | "Stopped" header, "The AI couldn't finish this task." | web |
| Task stopped by the user | "Stopped by you" (summary: "You stopped this task.") | web, AI |
| AI lost the task | "The AI restarted and lost this task, so it didn't finish. Send it again." | cloud, agent |
| Routine done / failed | "Routine "<name>" finished (N steps)" / "Routine stopped at step N: <reason>" | cloud |
| Desktop app | "Desktop app coming soon." | web Settings |
| The Phonepilot Keyboard's status page | Title "Phonepilot Keyboard status", heading "Phonepilot Keyboard", the line under it starts with its Bluetooth name (`Phonepilot Keyboard F429-A` from 0.3.7, `Tappet Keyboard F429-A` on 0.3.6, `Clicker-F429-A` before); "Phonepilot Keyboard not reachable" | firmware `StatusPage` |
| The Phonepilot Keyboard's Wi-Fi setup hotspot (fallback) | Network `Phonepilot-Setup`, page title "Phonepilot Keyboard" | firmware `Provisioning` |

## Left as is on purpose

- The old names stay only where changing them would make someone link or attach again, or where people never see
  them: the `phonebridge://` scheme, app ids, the server address, error codes, contract fields and type names (list
  above, under "The names").
- **Webhook** and the webhook **key** on Routines: that card is for people wiring another service, and "key" is the
  plain word for the secret. The curl example shows the URL path (`/hooks/recipes/…`) because the path is the API.
- The simulator's dev panel (`web/src/mocks`) keeps developer wording but shows no ids.
- **Pairing mode** is allowed only as the name of the Phonepilot Keyboard's own mode: one press of the Keyboard's button
  turns it on, its screen shows **PAIR** and the Keyboard accepts a new phone for 120 s (`firmware/LEDGER.md` F-50).
  Our own action is still "attach", never "pair": "Press the Phonepilot Keyboard's button once to put it in pairing mode,
  then attach it."
- OS words inside OS steps: "Start Broadcast", "Settings → Accessibility → Touch → AssistiveTouch", "Pair", "Nearby
  devices" (the Android permission's own name).
- **USB** and "USB cable": the plain words for how the computer reaches a Phonepilot Keyboard. Never "serial" or "port".
- Technical setup lines about Wi-Fi ("2.4 GHz", "WPA2") because the Phonepilot Keyboard really needs them.
- The fallback Wi-Fi setup page's own field names ("Server origin", "Rig ID") and the status page's rows ("Server",
  "Rig", "Pointer mode"): bench tools for whoever builds the Keyboard, not part of the product's screens.
