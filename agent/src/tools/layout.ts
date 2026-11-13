// The phone's accessibility tree as a compact, numbered list next to each screenshot. It reads exact text where OCR
// guesses, and it still works when an app hides its pixels from screen sharing (WhatsApp, banking apps on Android 15+).
import type { A11yNode, Frame, OcrBox } from "@esp-auto/contracts";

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

/** The node's label for matching and reading: its text, else its description. */
export function nodeLabel(n: A11yNode): string {
  return clean(n.text) || clean(n.desc);
}

/** Nodes worth showing: labelled, or an input field; on screen and not zero-sized; duplicates (same label and centre) once. */
export function usefulNodes(nodes: A11yNode[]): A11yNode[] {
  const seen = new Set<string>();
  const out: A11yNode[] = [];
  for (const n of nodes) {
    const label = nodeLabel(n);
    if (!label && !n.editable) continue;
    if (n.w <= 0 || n.h <= 0) continue;
    const cx = n.x + n.w / 2;
    const cy = n.y + n.h / 2;
    if (cx < 0 || cx > 1 || cy < 0 || cy > 1) continue;
    const key = `${label}|${cx.toFixed(3)}|${cy.toFixed(3)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(n);
  }
  return out.sort((a, b) => (Math.abs(a.y - b.y) >= 0.01 ? a.y - b.y : a.x - b.x));
}

/** Labelled nodes as OCR-like boxes, so the approval gate and text lookups see what the layout says. */
export function nodeBoxes(nodes: A11yNode[] | undefined): OcrBox[] {
  return (nodes ?? []).flatMap((n) => {
    const text = [clean(n.text), clean(n.desc)].filter(Boolean).join(" ");
    return text ? [{ text, conf: 1, x: n.x, y: n.y, w: n.w, h: n.h }] : [];
  });
}

/** Numbered lines within a character budget: `3. "Send" (ImageButton, clickable) at 0.912,0.871 = px 420,668`. */
export function layoutLines(nodes: A11yNode[], img: { w: number; h: number }, budget: number): { lines: string[]; shown: number; total: number } {
  const useful = usefulNodes(nodes);
  const lines: string[] = [];
  let used = 0;
  for (const [i, n] of useful.entries()) {
    const text = clean(n.text);
    const desc = clean(n.desc);
    const label = text ? `"${clip(text)}"${desc && desc !== text ? ` desc "${clip(desc)}"` : ""}` : desc ? `desc "${clip(desc)}"` : "(no label)";
    const flags = [shortClass(n.cls), n.clickable ? "clickable" : "", n.editable ? "editable" : ""].filter(Boolean).join(", ");
    const cx = n.x + n.w / 2;
    const cy = n.y + n.h / 2;
    const line = `${i + 1}. ${label} (${flags}) at ${cx.toFixed(3)},${cy.toFixed(3)} = px ${Math.round(cx * img.w)},${Math.round(cy * img.h)}`;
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
  return "The image is black and there is no layout: the screen may be off, locked or still loading. Wait a moment and look again.";
}
