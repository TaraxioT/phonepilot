// Lane C. The `ui` command (fw ≥ 0.3.0): what only the hub knows, for the Clicker's screen and LEDs (contracts/src/device.ts).
// Pure helpers, so the throttle, the run → screen mapping and the transliteration are unit-tested without a Clicker.
import { BLE_NAME_PREFIX, clickerIdFromName, type DeviceCommand, type RunEvent } from "@phonepilot/contracts";

/** At most 2 `ui` commands per second per Clicker; the latest state wins. */
export const UI_MIN_INTERVAL_MS = 500;
/** Schema limits of the `ui` command. */
export const UI_PHONE_MAX = 24;
export const UI_TASK_MAX = 64;
export const UI_STEP_MAX = 999;

export type UiRun = "idle" | "working" | "done" | "failed";
export type UiCommand = Extract<DeviceCommand, { op: "ui" }>;

const REPLACEMENTS: [RegExp, string][] = [
  [/[‘’‚‛′´`]/g, "'"],
  [/[“”„‟″«»]/g, '"'],
  [/[‐-―−]/g, "-"],
  [/…/g, "..."],
  [/[×]/g, "x"],
  [/[ß]/g, "ss"],
  [/[æ]/g, "ae"], [/[Æ]/g, "AE"],
  [/[œ]/g, "oe"], [/[Œ]/g, "OE"],
  [/[ø]/g, "o"], [/[Ø]/g, "O"],
  [/[ł]/g, "l"], [/[Ł]/g, "L"],
  [/[đ]/g, "d"], [/[Đ]/g, "D"],
  [/[ð]/g, "d"], [/[Þ]/g, "Th"], [/[þ]/g, "th"],
  [/[€]/g, "EUR"], [/[£]/g, "GBP"], [/[₹]/g, "Rs"],
  [/[  -   　\t\r\n]/g, " "],
];

/**
 * Printable ASCII for the Clicker's screen font: accents are dropped (é → e), common punctuation is mapped (’ → ',
 * … → ...), anything else (emoji, other scripts) is removed; whitespace collapses. Longer text is cut to `max`
 * characters, ending in "..." when it was cut (never mid-way through that ellipsis).
 */
export function toAscii(text: string, max: number): string {
  let s = text.normalize("NFKD").replace(/[̀-ͯ]/g, "");
  for (const [re, to] of REPLACEMENTS) s = s.replace(re, to);
  s = s.replace(/[^\x20-\x7E]/g, "").replace(/ {2,}/g, " ").trim();
  if (s.length <= max) return s;
  if (max <= 3) return s.slice(0, max);
  return `${s.slice(0, max - 3).trimEnd()}...`;
}

/** What the hub shows on the Clicker for the run it holds. */
export interface UiRunState { runId: string | null; run: UiRun; step: number; task: string | null;
  /** True once the run reported an action or recipe step: then those count as steps, not raw commands. */
  actionSteps: boolean }

export const IDLE_RUN: UiRunState = { runId: null, run: "idle", step: 0, task: null, actionSteps: false };

/**
 * The screen state after one run event. A new run id starts over at step 0 (its task is filled in by the hub). Steps:
 * each action or recipe step; raw commands count only while the run has reported neither (an agent that only sends
 * commands). Outcomes: succeeded → done, failed → failed, cancelled → idle (the user stopped it; no ✗).
 */
export function nextUiRun(prev: UiRunState, runId: string, ev: RunEvent): UiRunState {
  const cur: UiRunState = prev.runId === runId ? { ...prev } : { ...IDLE_RUN, runId, run: "working" };
  switch (ev.type) {
    case "status":
      if (ev.status === "succeeded") cur.run = "done";
      else if (ev.status === "failed") cur.run = "failed";
      else if (ev.status === "cancelled") cur.run = "idle";
      else cur.run = "working";
      break;
    case "done":
      cur.run = ev.outcome === "succeeded" ? "done" : ev.outcome === "failed" ? "failed" : "idle";
      break;
    case "action":
    case "recipe_step":
      if (!cur.actionSteps) { cur.actionSteps = true; cur.step = 0; }
      cur.step = Math.min(UI_STEP_MAX, cur.step + 1);
      if (cur.run === "idle") cur.run = "working";
      break;
    case "command":
      if (!cur.actionSteps) cur.step = Math.min(UI_STEP_MAX, cur.step + 1);
      if (cur.run === "idle") cur.run = "working";
      break;
    default:
      break;
  }
  return cur;
}

/**
 * The `ui` command for the served phone and run state (names transliterated and cut to the schema limits). phoneId lets
 * fw ≥ 0.3.2 show the name only while that exact phone is its connected Bluetooth peer.
 */
export function uiCommand(phoneName: string | null, r: UiRunState, phoneId?: string | null): UiCommand {
  const cmd: UiCommand = { op: "ui", phone: toAscii(phoneName ?? "", UI_PHONE_MAX), run: r.run };
  if (phoneId) cmd.phoneId = phoneId;
  if (r.run !== "idle" && r.task) {
    const task = toAscii(r.task, UI_TASK_MAX);
    if (task) cmd.task = task;
  }
  if (r.run !== "idle") cmd.step = Math.max(0, Math.min(UI_STEP_MAX, r.step));
  return cmd;
}

const same = (a: UiCommand | null, b: UiCommand | null): boolean =>
  !!a && !!b && a.phone === b.phone && a.phoneId === b.phoneId && a.run === b.run && a.task === b.task && a.step === b.step;

/**
 * ≤ 1 send per `minMs`, latest state wins. offer() returns the command to send now, or how long to wait before calling
 * flush() (only the newest offered state is kept). An unchanged state is not resent unless forced (a Clicker that just
 * said hello has a fresh screen).
 */
export class UiThrottle {
  private lastSentAt = Number.NEGATIVE_INFINITY;
  private lastSent: UiCommand | null = null;
  private pending: UiCommand | null = null;
  private forced = false;

  constructor(private readonly minMs = UI_MIN_INTERVAL_MS) {}

  offer(cmd: UiCommand, now: number, force = false): { send: UiCommand | null; waitMs: number | null } {
    this.pending = cmd;
    this.forced ||= force;
    return this.flush(now);
  }

  flush(now: number): { send: UiCommand | null; waitMs: number | null } {
    if (!this.pending) return { send: null, waitMs: null };
    if (!this.forced && same(this.pending, this.lastSent)) {
      this.pending = null;
      return { send: null, waitMs: null };
    }
    const since = now - this.lastSentAt;
    if (since < this.minMs) return { send: null, waitMs: this.minMs - since };
    const send = this.pending;
    this.pending = null;
    this.forced = false;
    this.lastSent = send;
    this.lastSentAt = now;
    return { send, waitMs: null };
  }

  /** Forget what was sent (the Clicker's socket closed): the next state goes out even if unchanged. */
  reset(): void {
    this.lastSent = null;
  }
}

/**
 * The Clicker's display name: its stored name through nameFromHello (so a name stored before a rename, "Clicker F429" or
 * "Tappet Keyboard F429", reads "Phonepilot Keyboard F429"; a name the owner chose stays as it is), else "Phonepilot
 * Keyboard " + the last 4 hex digits of its MAC, else "Phonepilot Keyboard".
 */
export function clickerDisplayName(stored: string | null | undefined, mac: string | null | undefined): string {
  if (stored) return nameFromHello(stored) ?? stored;
  const hex = (mac ?? "").replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  return hex.length >= 4 ? `${BLE_NAME_PREFIX} ${hex.slice(-4)}` : BLE_NAME_PREFIX;
}

/** Default names stored without an id before a rename (cloud db.ts createClicker), read as today's default. */
const FORMER_DEFAULT_NAMES = new Set(["Tappet Keyboard"]);

/**
 * The name to store from a hello's `name` (fw ≥ 0.3.0): the firmware's default name of any generation ("Phonepilot
 * Keyboard F429" from fw 0.3.7, "Tappet Keyboard F429" on 0.3.6, "Clicker-F429" before, with or without the mode letter;
 * contracts clickerIdFromName) → "Phonepilot Keyboard F429"; a former default without an id ("Tappet Keyboard") →
 * "Phonepilot Keyboard"; any other name trimmed and kept as it is; null when there is none.
 */
export function nameFromHello(name: string | undefined): string | null {
  if (!name) return null;
  const id = clickerIdFromName(name);
  if (id) return `${BLE_NAME_PREFIX} ${id}`;
  const n = name.trim();
  return FORMER_DEFAULT_NAMES.has(n) ? BLE_NAME_PREFIX : n || null;
}
