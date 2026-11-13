---
name: android-basics
description: How to drive an Android phone through the phone tools - Home, Back and Recents, search-to-launch, touch gestures, and typing non-ASCII text through the clipboard.
---

# Driving Android

## Navigation keys
- `system` `home` goes to the home screen, `back` goes back one screen, `app_switcher` shows recent apps. Back is the reliable way out of dialogs and menus.
- There is no search key on Android: `system` `search` and `keyboard_toggle` fail with `unsupported_on_platform`.

## Opening apps
- `open_app` goes home, swipes up to the app drawer, taps its "Search apps" box, types the name and taps the result. Check the next screenshot: if it fails with `text_not_found` (this launcher labels its drawer search differently, or the drawer did not open), look at the screen and open the app yourself: swipe up from the lower half of the home screen, then `tap_text` the app name, scrolling the drawer if needed.

## Touch
- The bridge is a touch screen on Android: taps, long presses and swipes behave like a finger.
- Swipe up (end y smaller than start y) to scroll down a list. Swipe from the very top down to open notifications.

## Typing
- `type_text` types ASCII directly. Other text (accents, emoji, other scripts) is pasted through the clipboard automatically; the result is the same.
- Tap a field to focus it before typing. `press_key` ENTER submits many fields.

## Phone-specific behaviour
- Some vendors (OriginOS, MIUI, One UI) show extra permission or "open with" sheets. Read them before tapping; anything that grants access or changes settings is the user's decision, so finish failed and describe it.
- Apps killed in the background may restart on their first screen. Check where you are after `open_app`.

## Layout list and hidden apps
- Every screenshot comes with a numbered layout list (the accessibility tree). Read text from it rather than from OCR,
  and tap a node at its px centre.
- Apps such as WhatsApp hide their screen from screen sharing on Android 15+: the image is black, but the layout list
  and taps still work. Find the field, contact or button in the layout list, tap its centre, then check the layout
  again. Before tapping Send, check the recipient and the message text in the layout list (and if this run offers
  `request_approval`, call it first).
