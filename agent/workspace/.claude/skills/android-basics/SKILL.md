---
name: android-basics
description: How to drive an Android phone through the phone tools - Home, Back and Recents, search-to-launch, touch gestures, and typing non-ASCII text through the clipboard.
---

# Driving Android

## Navigation keys
- `system` `home` goes to the home screen, `back` goes back one screen, `app_switcher` shows recent apps. Back is the reliable way out of dialogs and menus.
- `open_app` presses the search key, types the app name and presses Enter. On some launchers the search key opens a web search instead; if the next screenshot shows a browser or a web results page, go `home` and open the app from the app drawer (swipe up from the bottom of the home screen, then `tap_text` the app name).

## Touch
- The bridge is a touch screen on Android: taps, long presses and swipes behave like a finger.
- Swipe up (end y smaller than start y) to scroll down a list. Swipe from the very top down to open notifications.

## Typing
- `type_text` types ASCII directly. Other text (accents, emoji, other scripts) is pasted through the clipboard automatically; the result is the same.
- Tap a field to focus it before typing. `press_key` ENTER submits many fields.

## Phone-specific behaviour
- Some vendors (OriginOS, MIUI, One UI) show extra permission or "open with" sheets. Read them before tapping; anything that grants access or changes settings is the user's decision, so finish failed and describe it.
- Apps killed in the background may restart on their first screen. Check where you are after `open_app`.
