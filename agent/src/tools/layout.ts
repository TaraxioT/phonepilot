// The phone's accessibility tree as a compact, numbered list next to each screenshot. It reads exact text where OCR
// guesses, and it still works when an app hides its pixels from screen sharing (WhatsApp, banking apps on Android 15+).
import type { A11yNode, Frame } from "@phonepilot/contracts";
import { nodeBoxes, nodeLabel, usefulNodes } from "@phonepilot/core";

/** Character budgets for the list (about 4 characters per token). */
export const LAYOUT_BUDGET_SCREEN = 8000;
export const LAYOUT_BUDGET_AFTER_ACTION = 4000;
const MAX_LABEL = 80;

/** A real JPEG of real screen content is never this small per pixel; a black frame is. (FakeHub's 4-byte JPEG is ignored.) */
const BLANK_BYTES_PER_PIXEL = 0.02;
const MIN_REAL_JPEG = 100;

const clean = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const clip = (s: string) => (s.length > MAX_LABEL ? `${s.slice(0, MAX_LABEL - 1)}…` : s);
const shortClass = (cls: string) => cls.split(".").pop() || cls;

// Shared with performAction (core): the same nodes are matched there and listed here.
export { nodeBoxes, nodeLabel, usefulNodes };

/** `"Search" desc "Find chats"`, `desc "Send"` or `(no label)`. */
export function labelText(n: A11yNode): string {
  const text = clean(n.text);
  const desc = clean(n.desc);
  return text ? `"${clip(text)}"${desc && desc !== text ? ` desc "${clip(desc)}"` : ""}` : desc ? `desc "${clip(desc)}"` : "(no label)";
}

/** State flags (Android): `checked` / `unchecked` (checkable nodes only), `selected`, `focused`, `disabled`. */
export function stateFlags(n: A11yNode): string[] {
  return [n.checked === true ? "checked" : n.checked === false ? "unchecked" : "", n.selected ? "selected" : "", n.focused ? "focused" : "",
    n.disabled ? "disabled" : ""].filter(Boolean);
}

/** `ImageButton, clickable` or `CheckBox, clickable, checked, selected`. */
export function flagText(n: A11yNode): string {
  return [shortClass(n.cls), n.clickable ? "clickable" : "", n.editable ? "editable" : "", ...stateFlags(n)].filter(Boolean).join(", ");
}

/** What a node's state flags became: `["checked"]`, `["unchecked", "not selected"]`. Empty when they did not change. */
export function stateChanges(before: A11yNode, after: A11yNode): string[] {
  const out: string[] = [];
  if (before.checked !== after.checked && after.checked !== undefined) out.push(after.checked ? "checked" : "unchecked");
  if (!!before.selected !== !!after.selected) out.push(after.selected ? "selected" : "not selected");
  if (!!before.focused !== !!after.focused) out.push(after.focused ? "focused" : "not focused");
  if (!!before.disabled !== !!after.disabled) out.push(after.disabled ? "disabled" : "enabled");
  return out;
}

const centre = (n: A11yNode) => ({ x: n.x + n.w / 2, y: n.y + n.h / 2 });
/** A node's centre in px of the view space. */
const pxOf = (n: A11yNode, view: { w: number; h: number }) => {
  const c = centre(n);
  return `${Math.round(c.x * view.w)},${Math.round(c.y * view.h)}`;
};

/** Numbered lines within a character budget, centres in px of the view: `3. "Send" (ImageButton, clickable) at px 420,668`. */
export function layoutLines(nodes: A11yNode[], view: { w: number; h: number }, budget: number): { lines: string[]; shown: number; total: number } {
  const useful = usefulNodes(nodes);
  const lines: string[] = [];
  let used = 0;
  for (const [i, n] of useful.entries()) {
    const line = `${i + 1}. ${labelText(n)} (${flagText(n)}) at px ${pxOf(n, view)}`;
    if (used + line.length + 1 > budget) break;
    lines.push(line);
    used += line.length + 1;
  }
  return { lines, shown: lines.length, total: useful.length };
}

/** The image carries nothing: the app hides it (the phone says so), or it is near-empty JPEG with no OCR text. */
export function blankImage(frame: Frame): boolean {
  if (frame.hidden) return true;
  if (frame.ocr.length > 0 || frame.jpeg.length < MIN_REAL_JPEG) return false;
  return frame.jpeg.length / (frame.w * frame.h) < BLANK_BYTES_PER_PIXEL;
}

/** The plain notice for a black image, or null. */
export function blankNotice(frame: Frame): string | null {
  if (!blankImage(frame)) return null;
  const app = frame.fg ?? "The app in front";
  if (frame.hidden || usefulNodes(frame.a11y ?? []).length > 0) {
    return `${app} hides its screen from screen sharing; the image is black. Use the layout list to read and tap: tap a node at its `
      + "px centre, then check the layout again to confirm what happened.";
  }
  return "The image is black and there is no layout: the screen may be off or locked, or screen sharing stopped. Call wake_phone (screen "
    + "on, unlock, sharing restarted); if the app is only loading, wait a moment and look again.";
}

// ── Diffs between two layouts ──

/** Same place: centres within this normalised distance. */
const SAME_SPOT = 0.005;
/** A node whose label changed in place (a field being typed into) stays the same node within this distance. */
const IN_PLACE = 0.01;
/** More than this share of nodes changed: send the full list instead of a diff. */
export const DIFF_MAX_SHARE = 0.5;

export interface LayoutChange { before: A11yNode; after: A11yNode }
export type LayoutDiff =
  | { kind: "full"; reason: "first" | "app" | "size" | "many" }
  | { kind: "diff"; added: A11yNode[]; removed: A11yNode[]; changed: LayoutChange[]; unchanged: number };

const dist = (a: A11yNode, b: A11yNode) => {
  const p = centre(a);
  const q = centre(b);
  return Math.hypot(p.x - q.x, p.y - q.y);
};
const ident = (n: A11yNode) => `${shortClass(n.cls)}|${nodeLabel(n)}|${clean(n.desc)}`;
const sameFlags = (a: A11yNode, b: A11yNode) => flagText(a) === flagText(b);

/**
 * Compares two lists of useful nodes (see usefulNodes). Node ids are not stable across snapshots, so nodes are matched
 * by class and label: same spot = unchanged, elsewhere = moved; then a node of the same class in the same spot with a
 * new label is the same node changed (a text field being typed into). The rest is added or removed. Returns "full"
 * when there is nothing to compare with, the app or screen size changed, or more than half of the nodes changed.
 */
export function diffLayouts(prev: { fg?: string; w: number; h: number; nodes: A11yNode[] } | undefined,
  cur: { fg?: string; w: number; h: number; nodes: A11yNode[] }): LayoutDiff {
  if (!prev) return { kind: "full", reason: "first" };
  if ((prev.fg ?? "") !== (cur.fg ?? "")) return { kind: "full", reason: "app" };
  if (prev.w !== cur.w || prev.h !== cur.h) return { kind: "full", reason: "size" };
  const left = new Set(prev.nodes);
  const pending: A11yNode[] = [];
  let unchanged = 0;
  for (const n of cur.nodes) {
    const same = [...left].find((p) => ident(p) === ident(n) && sameFlags(p, n) && dist(p, n) <= SAME_SPOT);
    if (same) {
      left.delete(same);
      unchanged++;
    } else pending.push(n);
  }
  const changed: LayoutChange[] = [];
  const added: A11yNode[] = [];
  const nearest = (n: A11yNode, ok: (p: A11yNode) => boolean) =>
    [...left].filter(ok).sort((a, b) => dist(a, n) - dist(b, n))[0];
  for (const n of pending) {
    const before = nearest(n, (p) => ident(p) === ident(n))
      ?? nearest(n, (p) => p.cls === n.cls && dist(p, n) <= IN_PLACE);
    if (before) {
      left.delete(before);
      changed.push({ before, after: n });
    } else added.push(n);
  }
  const removed = [...left];
  const total = Math.max(prev.nodes.length, cur.nodes.length);
  if (total > 0 && added.length + removed.length + changed.length > total * DIFF_MAX_SHARE) return { kind: "full", reason: "many" };
  return { kind: "diff", added, removed, changed, unchanged };
}

/** Class, clickable and editable: what a node is, as opposed to the state it is in. */
const kindText = (n: A11yNode) => [shortClass(n.cls), n.clickable ? "clickable" : "", n.editable ? "editable" : ""].filter(Boolean).join(", ");

/**
 * The diff as short lines in px of the view:
 *   + "Delivered" (TextView) at px 540,1820
 *   - "Type a message" (EditText, editable) was at px 400,2200
 *   ~ "Type a message" → "hello" (EditText, editable) at px 400,2200
 *   ~ "Send" (ImageButton, clickable) at px 980,2200, was 980,2100
 *   ~ desc "Photo, 04:06" now checked, selected (at px 120,340)
 */
export function diffText(d: Extract<LayoutDiff, { kind: "diff" }>, view: { w: number; h: number }, budget: number): string {
  const count = d.added.length + d.removed.length + d.changed.length;
  if (count === 0) return `Layout unchanged since the last look (${d.unchanged} nodes).`;
  const lines = [
    ...d.changed.map(({ before, after }) => {
      const states = stateChanges(before, after);
      const samePlace = pxOf(before, view) === pxOf(after, view);
      // Only the state changed (a photo tile ticked, a tab picked): say what it is now.
      if (states.length && samePlace && labelText(before) === labelText(after) && kindText(before) === kindText(after)) {
        return `~ ${labelText(after)} now ${states.join(", ")} (at px ${pxOf(after, view)})`;
      }
      const label = labelText(before) === labelText(after) ? labelText(after) : `${labelText(before)} → ${labelText(after)}`;
      const flags = flagText(before) === flagText(after) ? flagText(after) : `${flagText(after)}; was ${flagText(before)}`;
      const was = samePlace ? "" : `, was ${pxOf(before, view)}`;
      return `~ ${label} (${flags}) at px ${pxOf(after, view)}${was}`;
    }),
    ...d.added.map((n) => `+ ${labelText(n)} (${flagText(n)}) at px ${pxOf(n, view)}`),
    ...d.removed.map((n) => `- ${labelText(n)} (${flagText(n)}) was at px ${pxOf(n, view)}`),
  ];
  const kept: string[] = [];
  let used = 0;
  for (const l of lines) {
    if (used + l.length + 1 > budget) break;
    kept.push(l);
    used += l.length + 1;
  }
  const more = kept.length < lines.length ? `\n… ${lines.length - kept.length} more changes not shown; call layout for the full list` : "";
  return `Layout changes since the last look (+ added, - removed, ~ changed; px centres; ${d.unchanged} unchanged nodes not repeated):\n`
    + `${kept.join("\n")}${more}`;
}
