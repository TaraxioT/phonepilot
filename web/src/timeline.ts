// Pure helpers that turn a task's StoredRunEvents into what the conversation shows: steps in plain words, the
// screenshots with the taps that led to them, and the answer.
import type { Action, ActionError, RunEvent, StoredRunEvent } from "@esp-auto/contracts";

export type Marker =
  | { kind: "tap" | "long_press"; x: number; y: number }
  | { kind: "swipe"; x: number; y: number; x2: number; y2: number }
  | { kind: "type"; x: number; y: number };

export type Shot = { seq: number; ts: number; frameKey: string; w: number; h: number; markers: Marker[]; caption: string };
export type Step = { seq: number; ts: number; text: string; state: "done" | "failed"; error?: string; shot?: Shot };
export type DoneEvent = Extract<RunEvent, { type: "done" }>;
export type TaskView = { steps: Step[]; shots: Shot[]; words: string | null; done: DoneEvent | null; doneAt: number | null };

const q = (s: string, max = 60) => `“${s.length > max ? `${s.slice(0, max)}…` : s}”`;

const SYSTEM_WORDS: Record<string, string> = {
  home: "Went to the home screen", back: "Went back", app_switcher: "Opened recent apps", search: "Opened search",
  keyboard_toggle: "Showed the keyboard", volume_up: "Turned the volume up", volume_down: "Turned the volume down",
};

/** One action in plain words, past tense ("Opened WhatsApp", "Tapped “Mum”"). Never coordinates. */
export function describeAction(a: Action): string {
  switch (a.op) {
    case "tap": return "Tapped the screen";
    case "long_press": return "Pressed and held";
    case "swipe": return Math.abs(a.y2 - a.y1) >= Math.abs(a.x2 - a.x1) ? (a.y2 < a.y1 ? "Scrolled down" : "Scrolled up") : "Swiped";
    case "tap_text": return `Tapped ${q(a.text)}`;
    case "type": return `Typed ${q(a.text, 40)}`;
    case "key": return `Pressed ${[...a.mods, a.key].map((k) => k.charAt(0) + k.slice(1).toLowerCase()).join("+")}`;
    case "system": return SYSTEM_WORDS[a.action] ?? "Pressed a system button";
    case "run_shortcut": return `Ran the shortcut ${q(a.name)}`;
    case "open_app": return `Opened ${a.name}`;
    case "expect": return a.absent ? `Checked ${q(a.text)} went away` : `Checked for ${q(a.text)}`;
    case "wait": return `Waited ${a.ms >= 1000 ? `${Math.round(a.ms / 100) / 10} s` : `${a.ms} ms`}`;
    case "screenshot": return "Saved a screenshot";
  }
}

/** A step that didn't work, in plain words. */
export function describeError(e: ActionError | undefined): string {
  switch (e) {
    case "text_not_found": return "Couldn't find it on the screen";
    case "expect_timeout": return "It didn't show up in time";
    case "bridge_offline": return "The Clicker is offline";
    case "bridge_error": return "The Clicker didn't manage it";
    case "phone_offline": return "The phone stopped sharing its screen";
    case "landscape_unsupported": return "Turn the phone upright";
    case "unsupported_on_platform": return "This phone can't do that";
    case "non_ascii_text": return "The Clicker can only type plain letters";
    case "paused": return "Stopped";
    case "approval_required": return "Needed your OK";
    case "approval_denied": return "You said no";
    default: return "Didn't work";
  }
}

function markerOf(a: Action): Marker | null {
  if (a.op === "tap" || a.op === "long_press") return { kind: a.op, x: a.x, y: a.y };
  if (a.op === "swipe") return { kind: "swipe", x: a.x1, y: a.y1, x2: a.x2, y2: a.y2 };
  return null;
}

/**
 * Steps, screenshots and the answer of one task. Each screenshot carries the taps since the one before it. `words` is
 * the AI's latest line when nothing has happened since it said it (what it is doing right now), else null.
 */
export function taskView(events: StoredRunEvent[]): TaskView {
  const steps: Step[] = [];
  const shots: Shot[] = [];
  let pending: Marker[] = [];
  let words: string | null = null;
  let wordsSeq = -1;
  let done: DoneEvent | null = null;
  let doneAt: number | null = null;
  let recipeStep = 0;
  for (const stored of events) {
    const e = stored.event;
    switch (e.type) {
      case "action": {
        const m = markerOf(e.action);
        if (m) pending.push(m);
        steps.push({ seq: stored.seq, ts: stored.ts, text: describeAction(e.action), state: e.ok ? "done" : "failed",
          ...(e.ok ? {} : { error: describeError(e.error) }) });
        break;
      }
      case "recipe_step":
        recipeStep = e.index + 1;
        steps.push({ seq: stored.seq, ts: stored.ts, text: `Step ${recipeStep}`, state: e.ok ? "done" : "failed",
          ...(e.ok ? {} : { error: describeError(e.error) }) });
        break;
      case "agent_text":
        words = e.text;
        wordsSeq = stored.seq;
        break;
      case "frame": {
        const last = steps.at(-1);
        const shot: Shot = { seq: stored.seq, ts: stored.ts, frameKey: e.frameKey, w: e.w, h: e.h, markers: pending,
          caption: last ? `After step ${steps.length} · ${last.text.charAt(0).toLowerCase()}${last.text.slice(1)}` : "Before the first step" };
        pending = [];
        shots.push(shot);
        if (last && !last.shot) last.shot = shot;
        break;
      }
      case "done":
        done = e;
        doneAt = stored.ts;
        break;
      default:
        break;
    }
  }
  // The AI's words describe what it is doing now only until the next step lands.
  const fresh = words !== null && wordsSeq > (steps.at(-1)?.seq ?? -1) ? words : null;
  return { steps, shots, words: fresh, done, doneAt };
}

/** 1:42 */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "Step 04" */
export const stepNumber = (n: number) => `Step ${String(n).padStart(2, "0")}`;
