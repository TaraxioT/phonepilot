# Incident: WhatsApp shows up black to the agent (2026-11-14)

**Run:** 01M7B94W6HW1ACVK0BWBQA2GAR, 01:51:23–01:53:29 IST, iQOO 11 (OriginOS 6, Android 16), WhatsApp 2.26.45.13.
**Task:** find the latest CoffeeZilla video on YouTube and share it to a WhatsApp contact with a greeting.
**Outcome:** failed safely. The video was found, nothing was sent, and the agent stopped and explained why.
**Severity:** high for the product. Any task that involves WhatsApp, or any app that hides itself from screen sharing,
can't be completed by looking at the screen.

## Timeline (IST)
| Time | Event |
|---|---|
| 01:51:36 | First frame; the agent opens YouTube via the app drawer and searches for CoffeeZilla |
| 01:52:12 | Finds the latest upload ("Investigating The President", 1 day ago) and taps Share |
| 01:52:16 | YouTube share sheet captured normally |
| 01:52:20 | Taps WhatsApp. WhatsApp's **"Send to" contact list is captured normally** (frame 24) |
| 01:52:22–25 | Taps WhatsApp's search icon and types the contact name |
| 01:52:24 → | **Every WhatsApp frame from here on is pure black** (mean brightness 0.004) |
| 01:52:30–39 | The agent waits and re-captures 5 times: still black |
| 01:52:42–50 | ESC, a tap, BACK: still black while WhatsApp is in front |
| 01:52:53–01:53:05 | HOME and the app drawer: **captured normally** (screen capture itself is healthy) |
| 01:53:07–21 | Reopens WhatsApp from the drawer: black again, 6 frames |
| 01:53:28 | The agent ends the run: "WhatsApp's screen shows up black to me", nothing sent |

## What it is not
- **Not a broken screen capture.** YouTube, the share sheet, the home screen and the app drawer were all captured
  during the same run, and PhoneBridge's capture service stayed in the foreground the whole time.
- **Not the board or the connection.** Every tap and key was acknowledged, with no phone or bridge disconnects in this run.
- **Not WhatsApp's `FLAG_SECURE`.** WhatsApp's windows carry no `SECURE` flag, and the first WhatsApp screen was
  captured fine.

## Root cause (high confidence)
**Android's screen-share protection hides WhatsApp from screen sharing.** Since Android 15, while an app is
sharing the screen (PhoneBridge uses MediaProjection), the system blanks the windows of apps that mark their content
as sensitive. It also hides notification details: OriginOS posted "Notification details will be hidden during sharing
or screen recording" for PhoneBridge.

Evidence on the phone:
- `global disable_screen_share_protections_for_apps_and_notifications = 0`: the protection is on. Turning it off is a
  Developer-options switch, which we don't use.
- `dumpsys window` has a `SensitiveContentPackages` list. It's empty now with WhatsApp in the background, and it's where
  an app is listed while it's being blanked.
- WhatsApp's chats and search went black, while its share picker didn't.

To be certain, run `dumpsys window` while WhatsApp is open during sharing and check that `com.whatsapp` is listed
under `SensitiveContentPackages`.

## Why the agent couldn't work around it
- The agent only looks at the JPEG plus OCR. Frames ask for the accessibility tree with `a11y: false` by default, so
  the agent never received the layout data that PhoneBridge's accessibility service (enabled) can provide.
- Screen-share protection blanks pixels, not the accessibility tree, and HID taps still reach the phone. So the agent
  could have read WhatsApp's buttons and contacts from the tree and tapped them.

## Fix
1. **Agent and actions (lanes A + R):** every frame request asks for `a11y: true`. The screen tool returns the node
   list (text, description, bounds) next to the image. When a frame is blank (near-zero brightness, no OCR), the
   agent is told "this app hides itself from screen sharing; use the layout list". `tap_text` and `expect` also match
   accessibility nodes, not only OCR.
2. **Android app (lane D):**
   - PhoneBridge's read-only accessibility service declares `isAccessibilityTool="true"`, so apps that mark data as
     sensitive still expose it to it.
   - Frames report the foreground package and a `blank` hint.
   - Confirm the root cause with the `SensitiveContentPackages` check above.
3. **Safety is unchanged.** Sending on WhatsApp still needs the user's Approve on the website.

## Related incidents tonight (already fixed)
- 01:34: a phone network blip left a half-open socket, so `phone_offline` ended a run after 5 s. Fixed by
  app liveness pings, hub dead-socket detection and agent retries (deployed 4d8b8e60).
- 01:44: the Lead's deploy rolled the agent container mid-run, and the run hung as "running". Being fixed in
  lane A (run watchdog, fail on container stop); deploys now check for live runs first.
