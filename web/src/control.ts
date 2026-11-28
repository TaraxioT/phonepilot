// Remote control, the pure part: pointer gestures and keys on the live screen → the DeviceCommand the Clicker plays,
// typing batched into `type`, and the marks the live screen draws for a command (yours or the AI's). No React here;
// components/RemoteScreen.tsx wires it to events, test/control.test.ts pins every rule.
import { type DeviceCommand, type Mod, type NamedKey, TYPE_CHUNK_MAX } from "@phonepilot/contracts";

// ── Rules (the numbers the final report and the tests quote) ─────────────────────────────────────────────────────
/** A press that moves less than this (CSS px on the picture) is a tap or a hold; more is a swipe. */
export const MOVE_SLOP_PX = 10;
/** Held this long without moving: a long press instead of a tap. */
export const HOLD_MS = 450;
/** A tap's own hold time (the contract's default). */
export const TAP_HOLD_MS = 60;
/** long_press holdMs bounds (DeviceCommand long_press). */
export const LONG_PRESS_MIN_MS = 300;
export const LONG_PRESS_MAX_MS = 5000;
/** swipe durationMs bounds (DeviceCommand swipe). */
export const SWIPE_MIN_MS = 50;
export const SWIPE_MAX_MS = 3000;
/** Wheel / trackpad: events closer than this belong to one gesture, which becomes one swipe when they stop. */
export const WHEEL_SETTLE_MS = 160;
/** A wheel gesture smaller than this (px of scroll) is ignored. */
export const WHEEL_MIN_PX = 4;
/** Wheel swipe: px of scroll per screen height of swipe, and the swipe's length bounds (fraction of the screen). */
export const WHEEL_PX_PER_SCREEN = 800;
export const WHEEL_MIN_LEN = 0.15;
export const WHEEL_MAX_LEN = 0.5;
export const WHEEL_SWIPE_MS = 250;
/** Typed characters wait this long for the next before they go as one `type`. */
export const TYPE_BATCH_MS = 150;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round = (v: number) => Math.round(v * 10_000) / 10_000;

// ── Where the picture is ─────────────────────────────────────────────────────────────────────────────────────────
export type Box = { left: number; top: number; width: number; height: number };

/**
 * The picture's own box inside the element that shows it with object-fit: contain: a frame of w×h scaled to fit,
 * centred, so the bands beside or above it (letterboxing) are not the phone.
 */
export function contentBox(el: Box, w: number, h: number): Box {
  if (!(w > 0 && h > 0) || !(el.width > 0 && el.height > 0)) return el;
  const scale = Math.min(el.width / w, el.height / h);
  const width = w * scale;
  const height = h * scale;
  return { left: el.left + (el.width - width) / 2, top: el.top + (el.height - height) / 2, width, height };
}

/** A point on the page → the phone's normalised coordinates (0..1). `null` when it lands outside the picture. */
export function toNorm(x: number, y: number, box: Box, clampInside = false): { x: number; y: number } | null {
  const nx = (x - box.left) / box.width;
  const ny = (y - box.top) / box.height;
  if (!clampInside && (nx < 0 || nx > 1 || ny < 0 || ny > 1)) return null;
  return { x: round(clamp(nx, 0, 1)), y: round(clamp(ny, 0, 1)) };
}

// ── Pointer gestures ─────────────────────────────────────────────────────────────────────────────────────────────
export type Press = { x: number; y: number; t: number };

/**
 * One press, from down to up (page px and ms), on a picture at `box` → the command. Hardly moved: a tap, or a
 * long_press with the real hold time when held for HOLD_MS or more. Moved: a swipe from down to up with the real
 * duration. Times are clamped to the contract; a press that starts outside the picture is nothing.
 */
export function gestureCommand(down: Press, up: Press, box: Box): DeviceCommand | null {
  const a = toNorm(down.x, down.y, box);
  if (!a) return null;
  const moved = Math.hypot(up.x - down.x, up.y - down.y);
  const held = Math.max(0, up.t - down.t);
  if (moved < MOVE_SLOP_PX) {
    if (held >= HOLD_MS) return { op: "long_press", x: a.x, y: a.y, holdMs: Math.round(clamp(held, LONG_PRESS_MIN_MS, LONG_PRESS_MAX_MS)) };
    return { op: "tap", x: a.x, y: a.y, holdMs: TAP_HOLD_MS };
  }
  const b = toNorm(up.x, up.y, box, true)!;
  return { op: "swipe", x1: a.x, y1: a.y, x2: b.x, y2: b.y, durationMs: Math.round(clamp(held, SWIPE_MIN_MS, SWIPE_MAX_MS)), steps: 20 };
}

/**
 * A wheel / trackpad gesture (the summed deltas, page px) at a point on the phone → one short swipe that scrolls the
 * same way: scrolling down (deltaY > 0) moves the finger up the screen. The longer the scroll, the longer the swipe.
 */
export function wheelCommand(dx: number, dy: number, at: { x: number; y: number }): DeviceCommand | null {
  const vertical = Math.abs(dy) >= Math.abs(dx);
  const d = vertical ? dy : dx;
  if (Math.abs(d) < WHEEL_MIN_PX) return null;
  const len = clamp(Math.abs(d) / WHEEL_PX_PER_SCREEN, WHEEL_MIN_LEN, WHEEL_MAX_LEN);
  const sign = d > 0 ? -1 : 1; // scroll down → finger moves up (towards 0)
  const from = (c: number) => clamp(c, 0.05 + len / 2, 0.95 - len / 2);
  if (vertical) {
    const cy = from(at.y);
    return { op: "swipe", x1: round(at.x), y1: round(cy - (sign * len) / 2), x2: round(at.x), y2: round(cy + (sign * len) / 2),
      durationMs: WHEEL_SWIPE_MS, steps: 20 };
  }
  const cx = from(at.x);
  return { op: "swipe", x1: round(cx - (sign * len) / 2), y1: round(at.y), x2: round(cx + (sign * len) / 2), y2: round(at.y),
    durationMs: WHEEL_SWIPE_MS, steps: 20 };
}

// ── Keys ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const NAMED: Record<string, NamedKey> = {
  Enter: "ENTER", Backspace: "BACKSPACE", Tab: "TAB", Escape: "ESC", Delete: "DELETE", ArrowUp: "UP", ArrowDown: "DOWN",
  ArrowLeft: "LEFT", ArrowRight: "RIGHT", Home: "HOME", End: "END", PageUp: "PAGE_UP", PageDown: "PAGE_DOWN",
};
const PRINTABLE = /^[\x20-\x7E]$/;

export type KeyInput = { key: string; code?: string; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; metaKey?: boolean };
export type KeyResult =
  | { kind: "text"; text: string }
  | { kind: "command"; cmd: DeviceCommand }
  /** Esc: the keyboard goes back to the page. */
  | { kind: "leave" }
  /** A character the Clicker can't type (outside printable ASCII). */
  | { kind: "unsupported" }
  /** Not ours: the browser keeps it (modifier keys alone, function keys, paste, ⌘K, ⌘.). */
  | { kind: "pass" };

/**
 * One key press while the screen has the keyboard. The focus rule: Esc gives the keyboard back to the page;
 * Shift+Esc sends Esc to the phone. ⌘/Ctrl+V pastes (the paste event types it), ⌘/Ctrl+K and ⌘/Ctrl+. stay the page's
 * (switcher, stop the AI). Printable characters are text; named keys and modifier combinations are `key` commands
 * (⌘ is GUI).
 */
export function keyCommand(e: KeyInput): KeyResult {
  const mods: Mod[] = [];
  if (e.ctrlKey) mods.push("CTRL");
  if (e.altKey) mods.push("ALT");
  if (e.metaKey) mods.push("GUI");
  const combo = mods.length > 0;
  if (e.key === "Escape" && !e.shiftKey && !combo) return { kind: "leave" };
  if ((e.metaKey || e.ctrlKey) && ["v", "V", "k", "K", "."].includes(e.key)) return { kind: "pass" };
  const named = NAMED[e.key];
  if (named) {
    if (e.shiftKey && named !== "ESC") mods.push("SHIFT");
    return { kind: "command", cmd: { op: "key", key: named, mods } };
  }
  if (e.key.length === 1 || [...e.key].length === 1) {
    // ⌥ on a Mac turns letters into other characters (⌥A = å): a combination means the key itself.
    const letter = combo && !PRINTABLE.test(e.key) ? /^(?:Key([A-Z])|Digit([0-9]))$/.exec(e.code ?? "") : null;
    if (letter) return { kind: "command", cmd: { op: "key", key: (letter[1] ?? letter[2]!).toLowerCase(), mods: e.shiftKey ? [...mods, "SHIFT"] : mods } };
    if (!PRINTABLE.test(e.key)) return { kind: "unsupported" };
    if (!combo) return { kind: "text", text: e.key };
    if (e.shiftKey) mods.push("SHIFT");
    return { kind: "command", cmd: { op: "key", key: e.key === " " ? "SPACE" : e.key.toLowerCase(), mods } };
  }
  return { kind: "pass" };
}

/** Pasted text → `type` texts of at most TYPE_CHUNK_MAX, keeping what the Clicker can type; `dropped` = something wasn't. */
export function pasteChunks(text: string): { chunks: string[]; dropped: boolean } {
  const normal = text.replace(/\r\n?/g, "\n").replace(/\t/g, " ");
  const kept = [...normal].filter((c) => c === "\n" || PRINTABLE.test(c)).join("");
  const chunks: string[] = [];
  for (let i = 0; i < kept.length; i += TYPE_CHUNK_MAX) chunks.push(kept.slice(i, i + TYPE_CHUNK_MAX));
  return { chunks, dropped: kept.length !== [...normal].length };
}

/**
 * Collects typed characters and sends them as one `type` after TYPE_BATCH_MS without a new one (or at TYPE_CHUNK_MAX).
 * `flush` sends what is waiting at once, so a key pressed after typing (Enter) goes after the text.
 */
export class TypeBatcher {
  private text = "";
  private timer: ReturnType<typeof setTimeout> | null = null;
  constructor(private readonly send: (cmd: DeviceCommand) => void, private readonly ms = TYPE_BATCH_MS) {}
  push(text: string) {
    this.text += text;
    if (this.timer) clearTimeout(this.timer);
    if (this.text.length >= TYPE_CHUNK_MAX) return this.flush();
    this.timer = setTimeout(() => this.flush(), this.ms);
  }
  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    while (this.text) {
      const chunk = this.text.slice(0, TYPE_CHUNK_MAX);
      this.text = this.text.slice(TYPE_CHUNK_MAX);
      this.send({ op: "type", text: chunk, charDelayMs: 25 });
    }
  }
  /** Drops what is waiting (the screen went away). */
  cancel() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.text = "";
  }
}

// ── Marks on the live screen ─────────────────────────────────────────────────────────────────────────────────────
export type Who = "you" | "ai";
export type LiveMark =
  | { id: number; who: Who; kind: "tap" | "long_press"; x: number; y: number }
  | { id: number; who: Who; kind: "swipe"; x: number; y: number; x2: number; y2: number }
  | { id: number; who: Who; kind: "caption"; text: string };

const CONSUMER_WORDS: Record<string, string> = {
  HOME: "Home", BACK: "Back", SEARCH: "Search", VOL_UP: "Volume up", VOL_DOWN: "Volume down", MUTE: "Mute",
  PLAY_PAUSE: "Play or pause", NEXT: "Next", PREV: "Previous", EJECT: "On-screen keyboard", POWER: "Power button",
};
/** A few characters at most: what was typed never shows large on the picture. */
const CAPTION_CHARS = 6;

/** "Enter", "Ctrl+C", "Home" … */
export function keyWords(cmd: Extract<DeviceCommand, { op: "key" }>): string {
  const name = (k: string) => (k.length === 1 ? k.toUpperCase() : k === "ESC" ? "Esc" : k === "GUI" ? "Cmd"
    : k.split("_").map((p) => p.charAt(0) + p.slice(1).toLowerCase()).join(" "));
  return [...cmd.mods, cmd.key].map(name).join("+");
}

/** The mark a command leaves on the live screen, or null (setup and status commands leave none). */
export function markOf(cmd: DeviceCommand, who: Who, id: number): LiveMark | null {
  switch (cmd.op) {
    case "tap":
    case "long_press": return { id, who, kind: cmd.op, x: cmd.x, y: cmd.y };
    case "swipe": return { id, who, kind: "swipe", x: cmd.x1, y: cmd.y1, x2: cmd.x2, y2: cmd.y2 };
    case "type": {
      const t = cmd.text.replace(/\n/g, " ");
      return { id, who, kind: "caption", text: `Typing “${t.length > CAPTION_CHARS ? `${t.slice(0, CAPTION_CHARS)}…` : t}”` };
    }
    case "key": return { id, who, kind: "caption", text: keyWords(cmd) };
    case "consumer": return { id, who, kind: "caption", text: CONSUMER_WORDS[cmd.usage] ?? "A phone button" };
    default: return null;
  }
}

/** A stable key for "is this the command I just sent" (the hub echoes the person's own commands as user_action). */
export function commandKey(cmd: DeviceCommand): string {
  return JSON.stringify(cmd, Object.keys(cmd).sort());
}
