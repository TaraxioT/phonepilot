import type { A11yNode, Frame, OcrBox } from "@phonepilot/contracts";

/** Boxes whose tops differ by less than this are on the same row (sorted left-to-right). */
const ROW_TOLERANCE = 0.01;

export const normalizeText = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

interface Rect { x: number; y: number; w: number; h: number }

function readingOrder(a: Rect, b: Rect): number {
  if (Math.abs(a.y - b.y) >= ROW_TOLERANCE) return a.y - b.y;
  return a.x - b.x;
}

/** Exact matches first, then substrings; each group top-to-bottom then left-to-right. `labels` gives an item's texts. */
function rank<T extends Rect>(items: T[], q: string, labels: (t: T) => string[]): { item: T; label: string }[] {
  const exact: { item: T; label: string }[] = [];
  const partial: { item: T; label: string }[] = [];
  for (const item of items) {
    const ls = labels(item);
    const e = ls.find((l) => normalizeText(l) === q);
    if (e !== undefined) exact.push({ item, label: e });
    else {
      const p = ls.find((l) => normalizeText(l).includes(q));
      if (p !== undefined) partial.push({ item, label: p });
    }
  }
  const byPos = (a: { item: T }, b: { item: T }) => readingOrder(a.item, b.item);
  return [...exact.sort(byPos), ...partial.sort(byPos)];
}

/** Case-insensitive, whitespace collapsed; exact matches first; ties top-to-bottom then left-to-right. */
export function findText(ocr: OcrBox[], text: string, occurrence = 1): OcrBox | null {
  const q = normalizeText(text);
  if (!q) return null;
  return rank(ocr, q, (b) => [b.text])[occurrence - 1]?.item ?? null;
}

export const boxCenter = (b: Rect) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/** A text match on a frame: where it is, its centre, and which source found it. */
export interface TextMatch extends Rect {
  source: "ocr" | "a11y";
  /** The OCR text, or the node's text or content description that matched. */
  text: string;
  cx: number;
  cy: number;
}

export interface FindOptions {
  /** 1-based, counted within the source that answers (default 1). */
  occurrence?: number;
  /** Only consider candidates (OCR boxes or nodes) for which this is true. */
  where?: (r: Rect) => boolean;
}

/**
 * Finds `text` on a frame in both the OCR boxes and the accessibility nodes (text and content description), with
 * findText's rules in each. OCR is searched first on a visible frame; accessibility first when `frame.hidden` (the app
 * hides itself from screen sharing) or OCR is empty. If the first source has no match, the other one is used.
 */
export function findOnFrame(frame: Pick<Frame, "ocr" | "a11y" | "hidden">, text: string, opts: FindOptions = {}): TextMatch | null {
  const q = normalizeText(text);
  if (!q) return null;
  const n = opts.occurrence ?? 1;
  const where = opts.where ?? (() => true);
  const fromOcr = (): TextMatch | null => {
    const m = rank(frame.ocr.filter(where), q, (b) => [b.text])[n - 1];
    return m ? match("ocr", m.label, m.item) : null;
  };
  const fromA11y = (): TextMatch | null => {
    const nodes = (frame.a11y ?? []).filter((nd) => nd.w > 0 && nd.h > 0 && where(nd));
    const m = rank(nodes, q, nodeLabels)[n - 1];
    return m ? match("a11y", m.label, m.item) : null;
  };
  const a11yFirst = frame.hidden === true || frame.ocr.length === 0;
  return a11yFirst ? (fromA11y() ?? fromOcr()) : (fromOcr() ?? fromA11y());
}

const nodeLabels = (nd: A11yNode) => [nd.text, nd.desc].filter((s): s is string => !!s);

function match(source: TextMatch["source"], text: string, r: Rect): TextMatch {
  const c = boxCenter(r);
  return { source, text, x: r.x, y: r.y, w: r.w, h: r.h, cx: c.x, cy: c.y };
}
