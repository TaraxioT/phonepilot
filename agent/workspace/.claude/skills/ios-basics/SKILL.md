---
name: ios-basics
description: How to drive an iPhone through the phone tools - looking with screen, the fixed view space, Spotlight and Shortcuts, batching with steps, the AssistiveTouch pointer, the on-screen keyboard, going back without a back button, and screenshots.
---

# Driving iOS

## Fast paths first
- `run_shortcut` runs a Shortcut by name through Spotlight (Cmd+Space, type the name, Enter). If the user names a Shortcut, or the task is one a Shortcut covers, use it.
- `open_app` opens an app the same way. It is faster and more reliable than finding an icon on the home screen.
- `system` with `home` goes to the home screen (Cmd+H). `search` opens Spotlight. `app_switcher` shows recent apps.
- `steps` runs up to 10 actions in order and returns one screenshot at the end; it stops at the first failure and
  says which step failed. Batch predictable sequences (`open_app`, `tap_text` a known label, `type`, `expect` the next
  screen); use single tools when the next step depends on what appears.

## The pointer
- iOS sees the Clicker as a mouse through AssistiveTouch. A tap moves the pointer and clicks; you may see a grey round pointer on screenshots. Ignore it.
- Taps land well on buttons and list rows. Very small targets (under about 30 px of the view) can miss; prefer `tap_text` on their label, or tap the centre of the row.
- Swipes scroll lists: swipe up (end y smaller than start y) to see content further down. In relative mouse mode swipes are unsupported and return `unsupported_on_platform`; scroll with the keyboard instead (Page Down / arrow keys) or tap visible items.
- Long press opens context menus and app icon menus.

## Keyboard
- `type_text` types ASCII only. Text with other characters fails with `non_ascii_text` on iOS; tell the user instead of changing their text.
- With a hardware keyboard attached, iOS often hides the on-screen keyboard. Typing still works when a field is focused. `system` `keyboard_toggle` (Eject) shows or hides it if you need to see it.
- Focus a field by tapping it before typing. `press_key` ENTER submits search fields and many forms.

## Going back
- iOS has no system back key. Use the app's back button (usually top-left, often labelled with the previous screen's name or "<"), a Cancel / Done / Close button, or swipe from the left edge to the right (start x near 0).
- To leave an app, use `system` `home`.

## Looking
- `screen` is how you look on iOS: a screenshot with OCR boxes. Each action also returns a screenshot. `layout`
  (the accessibility tree) is Android only and fails with `unsupported_on_platform` here.
- One pixel space for the whole run, the view: the screen scaled so its longest side is 1024 (a 1206×2622 iPhone is a
  471×1024 view). Every screenshot is exactly that size, OCR boxes use it, and `tap`, `long_press`, `swipe` and `steps`
  take it.

## Screenshots
- `save_screenshot` is not available on iOS yet. If the user has a Shortcut that uses the "Take Screenshot" action, run
  it with `run_shortcut`; otherwise finish failed and ask the user to create one.
- Never try button or key combinations or other workarounds, and do not change settings (AssistiveTouch, Back Tap,
  Control Center) to get a screenshot.

## Do not change the phone's setup
- Do not change Settings, Control Center, the home screen or any other persistent configuration to work around a
  missing capability. Finish failed and say what is missing.

## Things that look like progress but are not
- A Spotlight result list does not mean the app opened. Check the next screenshot.
- Alerts ("Allow …", "Trust …", "Sign in") need the user. Buttons that send, pay or confirm act at once (if this run offers `request_approval`, call it first), so check the recipient and text before tapping; anything about passwords or accounts, finish failed and say what the phone is asking.
