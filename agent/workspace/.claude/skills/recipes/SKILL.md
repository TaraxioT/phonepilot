---
name: recipes
description: How to write a good recipe with save_recipe - step format, normalized coordinates, expect checkpoints and {{param}} placeholders, so the task replays without the agent.
---

# Writing recipes

A recipe replays later with no model in the loop, so it must not depend on your judgement. Each step is one action. If a check fails, the replay stops and a repair run starts.

## Step format (JSON)
- `{"op":"open_app","name":"Messages"}` and, on iOS, `{"op":"run_shortcut","name":"Lights Off"}` (runs the Shortcut through Safari's shortcuts:// link, about 13 s, and ends on the home screen)
- `{"op":"tap_text","text":"New Message"}` (add `"occurrence":2` for the second match from the top)
- `{"op":"type","text":"{{body}}"}`, `{"op":"key","key":"ENTER"}`, `{"op":"system","action":"home"}`
- `{"op":"expect","text":"Delivered","timeoutMs":8000}` waits for text; `"absent":true` waits for it to disappear
- `{"op":"wait","ms":500}` only when nothing visible changes
- `{"op":"screenshot"}` saves the current screen to the phone's gallery (Android only; fails with `unsupported_on_platform` on iOS). Follow it with the steps that attach the newest gallery image where it is needed.
- `tap`, `long_press` and `swipe` take NORMALIZED coordinates 0..1 (x across, y down), not pixels: divide px of the view by the view's width or height (x 230 in a 461×1024 view is 0.5). Avoid them unless no label exists.
- Recipe steps are the same actions you batch with the `steps` tool, but always with normalized coordinates and with `expect` after every screen change.

## Rules
1. Start from a known state: `system` `home`, then `open_app` or `run_shortcut`.
2. Prefer `tap_text` on stable labels (button names, contact names) over coordinates.
3. Put an `expect` after every step that changes the screen, on text that proves the change happened. On Android the phone watches for the text itself, so an `expect` costs nothing beyond the wait; use generous timeouts for slow steps.
4. Use `{{param}}` for anything the user may change (message text, contact, time). Declare each in `params` with a description. Names are lowercase letters, digits and underscores. Add `"secret": true` to a param that holds a PIN, password, code or anything private; its value is then masked in repair prompts.
5. Only when this run offers the `request_approval` tool, mark the irreversible step with `"approve": true` on its `tap_text` so replays ask the user first. Otherwise leave `approve` out: replays run straight through, so put an `expect` on the recipient before the send step.
6. Save the whole recipe, from the first step to the final check. In a repair run, save the full corrected recipe, not only the changed steps.

## Example
{"name":"Text Mom","params":{"text":{"description":"message body"}},"steps":[
 {"op":"system","action":"home"},
 {"op":"open_app","name":"Messages"},
 {"op":"expect","text":"Messages"},
 {"op":"tap_text","text":"Mom"},
 {"op":"expect","text":"iMessage"},
 {"op":"type","text":"{{text}}"},
 {"op":"tap_text","text":"Send"},
 {"op":"expect","text":"Delivered","timeoutMs":10000}]}
