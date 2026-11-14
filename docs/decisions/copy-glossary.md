# Copy glossary (2026-11-14)

One vocabulary for the computer (`web/`), the phone apps (`apps/android`, `apps/ios`) and the errors the server sends.
Source: `docs/prompts/2026-11-14-clarity-overhaul.md` ("UI words"), D-1 to D-16 in `2026-11-14-phones-first.md`, and the
"Words on screen" table in `design/system.md`.

## The five words

| Word | Means | Never say |
|---|---|---|
| **AI** | The thing that works on a phone for you. | agent, runner, model, bot |
| **Phone** | A phone (or iPhone) linked to your account. Use its own name ("iQOO") when you can. | device, rig, handset |
| **Clicker** | The small Bluetooth accessory that taps and types on a phone. Use its name ("Clicker F429") when you can. | board, bridge, ESP, dongle, hub |
| **Task** | One thing you ask the AI to do on a phone. | run, job |
| **Routine** | A saved task that replays by hand, on a schedule or from another app. | recipe |

## Action phrases

| Phrase | Definition |
|---|---|
| **Add phone** | Link a phone to your account (computer: scan a code; phone: PhoneBridge opens and links). |
| **Attach Clicker** | Connect a Clicker to a phone over Bluetooth. A phone has at most one Clicker. |
| **Use it here** | Make this phone the one its Clicker serves now. |
| **Detach** | Remove the Clicker from a phone. The Clicker stays paired, so attaching again is quick. |
| **Unlink this phone** | Phone side only: forget the link to your account. |
| **Stop** | End a task now. |

## Banned words and what to say

| Banned | Say |
|---|---|
| rig, device, handset | phone (or the Clicker, when it is the Clicker) |
| board, bridge, hub, ESP, dongle | Clicker |
| runner, agent | the AI ("Start the AI on your Mac") |
| recipe | routine |
| run (noun) | task |
| token | key (only for the Routines webhook key); otherwise say nothing, the user never sees it |
| pointer mode, touch, abs_mouse, "mouse" | nothing; say "for this iPhone" |
| bond, pair (as our own action) | attach. "Pair" is allowed only when it is the name of an Android button the user must tap |
| server | esp-auto (or the host name in a link confirmation) |
| IDs (`ph_…`, `rig_…`, run ids, `v3`) | the name ("iQOO", "Clicker F429", "Morning check") |
| broadcast, accessibility service | "Let the AI see the screen" / "Show screen to the AI". The OS's own words are allowed only in the step that opens that OS screen ("Start Broadcast", "Settings → Accessibility → PhoneBridge") |

Error codes (`needs_clicker`, `bridge_offline`, `runner_offline`, …), contract fields, identifiers, log lines and
comments keep their names. They are not UI.

## Tone

- Short, plain, active voice. Sentence case. A status line has no full stop; a sentence has one.
- Say what happened, then what to do: "The Clicker is offline. Check that it is plugged in and on Wi-Fi, then try again."
- Never blame the user. Never show a code, a status number or a raw server message.
- Name things by name, not by id. A version number ("0.3.0") is fine.
- One verb per button. Buttons name the action ("Attach Clicker", "Use it here"), not the screen.
- Server error details are written for people the same way: the `error` code stays the same, the `detail` is the sentence.

## Canonical strings

| Moment | String | Where |
|---|---|---|
| Add phone (computer sheet) | "Scan with the phone's camera" / "PhoneBridge opens and links by itself. On an iPhone, tap Open in PhoneBridge." | `web` AddPhoneSheet, `/pair` |
| Add phone (waiting) | "Waiting for the phone to scan the code" | web sidebar row |
| Add phone (phone, Android) | "Link this phone" / "On your computer, open esp-auto and choose Add phone. Then scan the code with this phone's camera and tap the link." | Android SetupScreens |
| Add phone (phone, iPhone) | "Link this iPhone" / "On the computer, open esp-auto and choose Add phone. Point this iPhone's Camera at the code, then tap Open in PhoneBridge." | iOS PairView |
| Link to another esp-auto | "Link this phone to <host>?" (Android) / "Link this iPhone to a different esp-auto?" (iOS) and "Only continue if it's your own esp-auto." | Android MainActivity, iOS App |
| Setup step `linked` | "Linked to esp-auto" ("Linked as <name>" once done) | all |
| Setup step `screen` | "AI can see the screen"; action "Let the AI see the screen" (Android) / "Show screen to the AI" (iPhone) | all |
| Setup step `permissions` | Android "Notifications on"; iPhone "AssistiveTouch on" (action "Turn on AssistiveTouch") | all |
| Setup step `clicker_found` | "Clicker found" (working: "Looking for a Clicker nearby…") | Android, web |
| Setup step `clicker_connected` | "Clicker connected" ("Tap Pair when Android asks…" / "Pick your Clicker in the list iOS shows.") | all |
| Setup step `clicker_wifi` | "Clicker on Wi-Fi" ("Choose the Wi-Fi network for the Clicker") | all |
| Setup step `clicker_online` | "Clicker online" ("The Clicker is connecting to esp-auto…") | all |
| Setup step `test_tap` | "Test tap" ("Don't touch the screen. The Clicker taps the target.") | all |
| Setup step `ready` | "Ready" ("Ready. The AI can tap and type on this phone.") | all |
| Attach Clicker: none | "No Clicker" row; "Attach a Clicker so the AI can tap and type on this phone." | all |
| Attach Clicker: finish | "Finish attaching the Clicker" (web: "Finish attaching on the phone") | all |
| Attach Clicker: looking | "Looking for a Clicker nearby…" | Android, iOS |
| Attach Clicker: connected | "Attached · connected" | Android, iOS |
| Attach Clicker: not connected | "Attached · not connected. Keep it close to this phone." | Android, iOS |
| Attach Clicker: iPhone Settings step | "Open Settings → Bluetooth and tap <Clicker name>. Then come back. This step ticks by itself once the Clicker is connected." | iOS AttachSheet |
| Use it here | Row "Clicker on <phone>" with button **Use it here**; busy "Switching to this phone…" | all |
| Use it here refused (task) | "A task is using this Clicker. Stop it or wait for it to finish." | cloud, web, Android, iOS |
| Detach | "Detach the Clicker?" / "The AI can't tap on this phone until you attach a Clicker again. The Clicker stays paired, so that's quick." | web, Android, iOS |
| `needs_clicker` banner | "Attach a Clicker so the AI can work on this phone." | cloud, web composer and errors, phones |
| Clicker offline | "The Clicker is offline. Check that it is plugged in and on Wi-Fi, then try again." (status line: "Clicker offline") | cloud, web, phones, AI summary |
| Phone offline | "The phone isn't connected. Open PhoneBridge on it." (status line: "Offline · seen 10:42") | cloud, web |
| Removed phone | "This phone was removed. Scan a new code to link it again." | Android, iOS |
| Update the Clicker | "Update the Clicker to 0.3.0 to switch between two iPhones (or two Android phones)." | cloud, web, phones |
| AI not running | "The AI isn't running on your computer. Start the AI on your Mac, then try again." | cloud, web |
| Tasks paused | "Tasks are paused on the computer. Resume them there, then try again." | phones |
| Task done | "Done · 5 steps · 42 s" | web header |
| Task failed | "Stopped" header, "The AI couldn't finish this task." | web |
| Task stopped by the user | "Stopped by you" (summary: "You stopped this task.") | web, AI |
| AI lost the task | "The AI restarted and lost this task, so it didn't finish. Send it again." | cloud, agent |
| Routine done / failed | "Routine "<name>" finished (N steps)" / "Routine stopped at step N: <reason>" | cloud |
| Desktop app | "Desktop app coming soon." | web Settings |

## Left as is on purpose

- **PhoneBridge** is the phone app's name and stays everywhere.
- **Webhook** and the webhook **key** on Routines: that card is for people wiring another service, and "key" is the
  plain word for the secret. The curl example shows the URL path (`/hooks/recipes/…`) because the path is the API.
- The simulator's dev panel (`web/src/mocks`) keeps developer wording but shows no ids.
- OS words inside OS steps: "Start Broadcast", "Settings → Accessibility → Touch → AssistiveTouch", "Pair", "Nearby
  devices" (the Android permission's own name).
- Technical setup lines about Wi-Fi ("2.4 GHz", "WPA2") because the Clicker really needs them.
