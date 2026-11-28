// What the owner did on the phone by hand (remote control from the website) while the AI was working on it.
// The hub adds USER_ACTIONS_HEADER to its answers of the agent's /internal/rigs/:rigId/* requests (encodeURIComponent of
// a UserActions JSON). The hub client parses it on every response and queues the actions on the run's state; the phone
// tools' wrapper (withDeadline) drains the queue after each tool call and tells the AI in plain words.
import { UserAction } from "@phonepilot/contracts";
import { z } from "zod";

/**
 * One action the person took. `cmd` is read loosely: the hub cuts long typed text (and may mark the cut), which the strict
 * DeviceCommand schema would refuse, and the AI should still hear about it as sent.
 */
export interface OwnerAction { ts: number; ok: boolean; cmd: { op: string; [k: string]: unknown } }

const Loose = z.object({ ts: z.number(), ok: z.boolean(), cmd: z.looseObject({ op: z.string().min(1) }) });

/**
 * The actions in a USER_ACTIONS_HEADER value, oldest first. No header, an empty one or a malformed one (bad encoding, not
 * JSON, no actions array) gives []; an action that does not parse is skipped and the rest are kept.
 */
export function parseUserActionsHeader(value: string | null | undefined): OwnerAction[] {
  if (!value) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(decodeURIComponent(value));
  } catch {
    return [];
  }
  const actions = (raw as { actions?: unknown } | null)?.actions;
  if (!Array.isArray(actions)) return [];
  const out: OwnerAction[] = [];
  for (const a of actions) {
    // The contract shape first (typed DeviceCommand); then the loose one, so a cut "type" text still comes through.
    const strict = UserAction.safeParse(a);
    if (strict.success) {
      out.push(strict.data as OwnerAction);
      continue;
    }
    const loose = Loose.safeParse(a);
    if (loose.success) out.push(loose.data as OwnerAction);
  }
  return out.sort((x, y) => x.ts - y.ts);
}

const CONSUMER: Record<string, string> = {
  HOME: "pressed Home", BACK: "pressed Back", SEARCH: "pressed Search", VOL_UP: "pressed volume up", VOL_DOWN: "pressed volume down",
  MUTE: "pressed mute", PLAY_PAUSE: "pressed play/pause", NEXT: "pressed next track", PREV: "pressed previous track", EJECT: "pressed eject",
  POWER: "pressed the power button",
};
const MOD_NAME: Record<string, string> = { CTRL: "Ctrl", SHIFT: "Shift", ALT: "Alt", GUI: "Cmd" };

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** "12 s ago", "2 min ago", "just now". Clock skew between the hub and this Mac never makes it negative. */
export function agoText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 1) return "just now";
  if (s < 90) return `${s} s ago`;
  return `${Math.round(s / 60)} min ago`;
}

/** What one command did, in words, with points in px of `view` when it is known (else in % of the screen). */
export function commandText(cmd: OwnerAction["cmd"], view: { w: number; h: number } | undefined): string {
  const pt = (x: unknown, y: unknown): string => {
    const nx = num(x);
    const ny = num(y);
    if (nx === null || ny === null) return "a point on the screen";
    return view ? `(${Math.round(nx * view.w)}, ${Math.round(ny * view.h)})` : `${Math.round(nx * 100)}% across, ${Math.round(ny * 100)}% down`;
  };
  switch (cmd.op) {
    case "tap": return `tapped at ${pt(cmd.x, cmd.y)}`;
    case "long_press": return `long-pressed at ${pt(cmd.x, cmd.y)}`;
    case "swipe": return `swiped from ${pt(cmd.x1, cmd.y1)} to ${pt(cmd.x2, cmd.y2)}`;
    case "type": return `typed ${JSON.stringify(typeof cmd.text === "string" ? cmd.text : "")}`;
    case "key": {
      const mods = Array.isArray(cmd.mods) ? cmd.mods.map((m) => MOD_NAME[String(m)] ?? String(m)) : [];
      return `pressed ${[...mods, String(cmd.key ?? "a key")].join("+")}`;
    }
    case "consumer": return CONSUMER[String(cmd.usage)] ?? `pressed ${String(cmd.usage ?? "a button")}`;
    default: return `sent ${cmd.op}`;
  }
}

/**
 * The text block the AI gets after a tool call when the person used the phone since its last request. Coordinates are in
 * the run's view, the space the AI's own coordinates use.
 */
export function ownerActionsText(actions: OwnerAction[], view: { w: number; h: number } | undefined, now = Date.now()): string {
  const lines = actions.map((a) => `- ${agoText(now - a.ts)} the person ${commandText(a.cmd, view)}${a.ok ? "" : " (the Phonepilot Keyboard did not do it)"}`);
  return [
    `The person is using this phone alongside you, from the website. Since your last request they did this${view ? ` (px of the ${view.w}×${view.h} view)` : ""}:`,
    ...lines,
    "The screen may have changed, so the screen you saw last is out of date: look again (layout or screen) before your next tap, tap_text, "
      + "long_press or swipe. Build on what they did rather than undoing it; it is their phone and they may be helping with the task.",
  ].join("\n");
}
