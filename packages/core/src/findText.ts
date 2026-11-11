import type { OcrBox } from "@esp-auto/contracts";

/** Boxes whose tops differ by less than this are on the same row (sorted left-to-right). */
const ROW_TOLERANCE = 0.01;

export const normalizeText = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

function readingOrder(a: OcrBox, b: OcrBox): number {
  if (Math.abs(a.y - b.y) >= ROW_TOLERANCE) return a.y - b.y;
  return a.x - b.x;
}

/** Case-insensitive, whitespace collapsed; exact matches first; ties top-to-bottom then left-to-right. */
export function findText(ocr: OcrBox[], text: string, occurrence = 1): OcrBox | null {
  const q = normalizeText(text);
  if (!q) return null;
  const exact: OcrBox[] = [];
  const partial: OcrBox[] = [];
  for (const b of ocr) {
    const t = normalizeText(b.text);
    if (t === q) exact.push(b);
    else if (t.includes(q)) partial.push(b);
  }
  const ranked = [...exact.sort(readingOrder), ...partial.sort(readingOrder)];
  return ranked[occurrence - 1] ?? null;
}

export const boxCenter = (b: OcrBox) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
