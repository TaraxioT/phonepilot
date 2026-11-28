import { APPROVAL_KEYWORDS, APPROVAL_PROXIMITY, type OcrBox } from "@phonepilot/contracts";
import { boxCenter } from "./findText.js";

// Whole word: not preceded or followed by a letter or digit (any script), so "Sender" and "Ordering" don't match.
const KEYWORD_RE = new RegExp(`(?<![\\p{L}\\p{N}])(${APPROVAL_KEYWORDS.join("|")})(?![\\p{L}\\p{N}])`, "iu");

export function matchKeyword(text: string): string | undefined {
  return KEYWORD_RE.exec(text)?.[1]?.toLowerCase();
}

function distance(b: OcrBox, p: { x: number; y: number }): number {
  const inside = p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
  if (inside) return 0;
  const c = boxCenter(b);
  return Math.hypot(c.x - p.x, c.y - p.y);
}

/**
 * Global Constraints keyword list and the 0.08 proximity rule. `text` is the label a tap_text targets; `target` is the
 * tap point. A box counts when it contains the target or its center is within APPROVAL_PROXIMITY; the nearest wins.
 */
export function approvalGate(i: { target: { x: number; y: number } | null; text?: string; ocr: OcrBox[] }): { required: boolean; keyword?: string } {
  if (i.text !== undefined) {
    const keyword = matchKeyword(i.text);
    if (keyword) return { required: true, keyword };
  }
  if (i.target) {
    const target = i.target;
    const near = i.ocr
      .map((b) => ({ b, d: distance(b, target) }))
      .filter(({ d }) => d <= APPROVAL_PROXIMITY)
      .sort((a, b) => a.d - b.d);
    for (const { b } of near) {
      const keyword = matchKeyword(b.text);
      if (keyword) return { required: true, keyword };
    }
  }
  return { required: false };
}
