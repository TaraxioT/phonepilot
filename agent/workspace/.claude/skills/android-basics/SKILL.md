---
name: android-basics
description: How to drive an Android phone through the phone tools - looking with the layout list, state flags and diffs, the fixed view space, opening apps directly, batching with steps, Home, Back and Recents, touch gestures, typing non-ASCII text, and saving screenshots.
---

# Driving Android

## Looking: layout first
- `layout` reads the screen as text from the accessibility tree: a numbered list of nodes with their text or
  description, class, clickable/editable, state flags, and centre in px. No image, so it is cheap. Start with it.
  Example line: `12. desc "Photo, 04:06" (CheckBox, clickable, checked, selected) at px 120,340`.
- State flags: `checked` / `unchecked` (checkboxes, switches, selectable photos), `selected` (tabs, chips, picked
  items), `focused` (the field you type into), `disabled` (greyed out). Gallery tiles often have no label; they still
  appear, as `(no label)` with their flags. A diff reports a flag change as `~ desc "Photo, 04:06" now checked` (or
  `now unchecked`). Check the flag after tapping a photo or checkbox instead of tapping it again.
- After every action you get the layout as text. If little changed it is a diff against your last look:
  `+` added, `-` removed (with where it was), `~` changed (old → new text, or `was` the old position), and a count of
  unchanged nodes that are not repeated. Anything not in the diff is still where it was. A different app, a scroll or a
  big change sends the full list again.
- One pixel space for the whole run, the view: the screen scaled so its longest side is 1024 (a 1440×3200 phone is a
  461×1024 view). Layout lists, diffs, OCR boxes and screenshots all use it (a screenshot image is the view's size), and
  `tap`, `long_press`, `swipe` and `steps` take it. Never convert between spaces.
- The layout cannot show colours, pictures, video or icons without a label. Use `screen` when those matter, or when the
  layout is thin (an action that finds fewer than 4 labelled nodes attaches a screenshot by itself: games, maps, camera).
- `wait_for` is watched on the phone itself: it returns as soon as the text appears (or disappears), so prefer it to
  looking again and again while something loads or sends.

## Navigation keys
- `system` `home` goes to the home screen, `back` goes back one screen, `app_switcher` shows recent apps. Back is the reliable way out of dialogs and menus.
- There is no search key on Android: `system` `search` and `keyboard_toggle` fail with `unsupported_on_platform`.

## Opening apps
- `open_app` first, from wherever you are: the phone opens the app directly by its launcher label (exact, then prefix,
  then contains) or package name, in well under a second. No Home, app drawer or search needed.
- `text_not_found` from `open_app` means no app has that name, or several do (the error lists them as
  "Label (package)"): call it again with the exact label or the package name. If the phone has no app by that name,
  the app is not installed; say so rather than searching the drawer.
- Older phone apps cannot open apps directly; then `open_app` goes home, swipes up to the app drawer, types the name
  into its search and taps the result. If that fails with `text_not_found`, open the drawer yourself (swipe up from
  the lower half of the home screen) and `tap_text` the app name, scrolling if needed.

## Batching with steps
- `steps` runs up to 10 actions in order (the same ops as the single tools; px of the view for tap, long_press and
  swipe), stops at the first failure and looks once at the end. Every model turn costs seconds, so batch whatever is
  predictable, with `expect` checkpoints where a screen must appear:
  `[{"op":"open_app","name":"WhatsApp"},{"op":"tap_text","text":"Search"},{"op":"type","text":"George"},`
  `{"op":"expect","text":"George Mathew"},{"op":"tap_text","text":"George Mathew"}]`
- The answer starts with a per-step line, e.g. `Steps: 1 ok (opened WhatsApp) · 2 ok · 3 failed: text_not_found
  "Search" · 4–5 not run`, then the layout. Carry on from the failed step with single tools.
- Use single tools when the next step depends on what appears (an unknown list, a dialog that may or may not show).

## Touch
- The Clicker is a touch screen on Android: taps, long presses and swipes behave like a finger.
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
- Example: "Send a screenshot of the home screen to George on WhatsApp": one `steps` call with `system` home,
  `save_screenshot` (`{"op":"screenshot"}`), `open_app` WhatsApp, `tap_text` George, `expect` the chat; then tap the
  attach (paperclip) or camera button, choose Gallery, tap the newest image (its tile shows `now checked` or the
  preview opens), check the preview, send.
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
