---
name: android-basics
description: How to drive an Android phone through the phone tools - looking with the layout list and diffs, Home, Back and Recents, search-to-launch, touch gestures, typing non-ASCII text, and saving screenshots.
---

# Driving Android

## Looking: layout first
- `layout` reads the screen as text from the accessibility tree: a numbered list of nodes with their text or
  description, class, clickable/editable, and centre (normalised x,y and px). No image, so it is cheap. Start with it.
- After every action you get the layout as text. If little changed it is a diff against your last look:
  `+` added, `-` removed (with where it was), `~` changed (old → new text, or `was` the old position), and a count of
  unchanged nodes that are not repeated. Anything not in the diff is still where it was. A different app, a scroll or a
  big change sends the full list again.
- Every observation states its pixel space ("Pixel coordinates ... now refer to this W×H screen" for a layout, "... this
  W×H image" for a screenshot). Pointer coordinates always refer to the latest one.
- The layout cannot show colours, pictures, video or icons without a label. Use `screen` when those matter, or when the
  layout is thin (an action that finds fewer than 4 labelled nodes attaches a screenshot by itself: games, maps, camera).
- `wait_for` is watched on the phone itself: it returns as soon as the text appears (or disappears), so prefer it to
  looking again and again while something loads or sends.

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

## Screenshots
- To take a screenshot for the user (to send, share or keep), call `save_screenshot`. It saves the current screen to the
  gallery (Pictures/Screenshots) and does not change the screen. Then open the target app, use its attach / gallery /
  photo button and pick the newest image.
- Example: "Send a screenshot of the home screen to George on WhatsApp": `system` home, `save_screenshot`, `open_app`
  WhatsApp, `tap_text` George, tap the attach (paperclip) or camera button, choose Gallery, pick the newest image, check
  the preview, send.
- Never try key combinations (Meta+Ctrl+S and the like), the power+volume buttons, Quick Settings tiles or Recents to
  take one. If `save_screenshot` fails, finish failed and say so.

## Do not change the phone's setup
- Do not change system settings, the Quick Settings layout (no editing or dragging tiles), the home screen, default apps
  or any other persistent configuration to work around a missing capability. If the task cannot be done with the
  tools, finish failed and explain what is missing.

## Layout list and hidden apps
- Read text from the layout list rather than from OCR, and tap a node at its px centre (or `tap_text` its label).
- Apps such as WhatsApp hide their screen from screen sharing on Android 15+: the image is black, but the layout list
  and taps still work. Find the field, contact or button in the layout list, tap its centre, then check the layout
  again. Before tapping Send, check the recipient and the message text in the layout list (and if this run offers
  `request_approval`, call it first).
