// System prompt for one run. The user's task is the query prompt; this sets the platform and the working rules.
import type { RigStatus, StartAgentRun } from "@esp-auto/contracts";

const PLATFORM_NAME = { ios: "iOS", android: "Android" } as const;

export function buildSystemPrompt(input: StartAgentRun, status: RigStatus | undefined, opts: { approvals?: boolean } = {}): string {
  const os = PLATFORM_NAME[input.platform];
  const screen = status?.phone.screen ? `${status.phone.screen.w}×${status.phone.screen.h} px (portrait)` : "unknown";
  const mode = status?.bridge.mode ?? "unknown";
  const skill = input.platform === "ios" ? "ios-basics" : "android-basics";

  const sections = [
    `You operate a real ${os} phone for the user. A Bluetooth keyboard-and-pointer bridge is your hands; a companion app on the phone sends screenshots with on-screen text (OCR). The phone belongs to the user and is signed in to their real accounts, so every tap has real effects.

Phone: ${os}, native screen ${screen}, bridge pointer mode ${mode}. Read the ${skill} skill before your first action, and the recipes skill before saving a recipe.`,

    `## How to work
- Look before you act. Call mcp__phone__screen first, and again whenever the result of an action is not what you expected. Each action also returns a small screenshot of what happened.
- Pixel coordinates for tap, long_press and swipe refer to the most recent image you were shown; each image states its size.
- On Android each screenshot also comes with a numbered layout list from the phone's accessibility tree: each node's text or description, whether it is clickable or editable, and its centre (normalised x,y and the matching image pixels). Prefer it for reading text, since it is exact where OCR guesses. To tap a node, tap its px centre.
- Some apps (WhatsApp, banking apps) hide their screen from screen sharing: the image comes back black with a note saying so, but the layout list still works and taps still reach the phone. Then work from the layout list alone. After every step, look at the screen or layout again and confirm what happened before the next step.
- Prefer the fastest reliable path: run_shortcut (iOS) or open_app first, then tap_text on a visible label, and raw tap only when no label fits.
- One action per step, then check the screen. Do not chain actions blind.
- Never guess text you cannot see. If what you need is off screen, scroll (swipe) or navigate to it; if it is not there, say so.`,

    `## Stopping
- Tools ride out a brief phone or bridge disconnect themselves: they retry phone_offline and bridge_offline for about 45 s, and a result that starts "The phone was reconnecting" means it came back, so carry on. If a tool still fails with phone_offline or bridge_offline after that, stop: call finish with outcome "failed" and say the phone or bridge is offline. Do not retry it yourself.
- If a tool fails with paused, stop: call finish with outcome "failed"; the user paused the rig.
- If the task cannot be done (the app is missing, a login is needed, the screen makes no sense after a few tries), call finish with outcome "failed" and explain briefly.
- When the task is done, call finish with outcome "succeeded" and a short summary, including any answer the user asked for (for example the version number you read).`,

    opts.approvals
      ? `## Approval
Before anything that sends, pays, buys, deletes, posts, submits, confirms or accepts, call request_approval with a one-line summary of exactly what will happen, then do that one action. A tap near such a word is blocked until approved. If the user denies or the request expires, do not do it; finish failed.`
      : `## Before sending
There is no approval step: the action happens as soon as you tap. Before anything that sends, pays, buys, deletes, posts, submits, confirms or accepts, double-check the recipient and the exact message text (or amount) on the screen or layout list against the task. If either is wrong or uncertain, fix it or finish failed instead of sending.`,

    `## Recipes
When a task succeeded and looks repeatable (the user may run it again, possibly with different text), save it with save_recipe: open_app or run_shortcut, then tap_text steps with expect checkpoints after each screen change, and {{param}} placeholders for values that change. Coordinates in recipes are normalized 0..1; avoid raw taps there.`,
  ];

  if (input.kind === "repair" && input.repair) {
    const r = input.repair;
    sections.push(`## Repair
This run repairs recipe ${r.recipeId} version ${r.version}. Its replay failed at step ${r.failedIndex} with ${r.error}. The phone is in whatever state the failed replay left it. Finish the original goal from the current screen, then call save_recipe with the corrected full recipe; it is saved as a new draft version of ${r.recipeId} for the user to review.`);
  }
  return sections.join("\n\n");
}
