// Accessibility-tree helpers shared by performAction (phone-side waits) and the agent (layout lists, approval gate).
import type { A11yNode, OcrBox, TreeSnapshot } from "@phonepilot/contracts";

const clean = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

/** The node's label for matching and reading: its text, else its description. */
export function nodeLabel(n: A11yNode): string {
  return clean(n.text) || clean(n.desc);
}

/** The node's centre is on screen (trees can hold scrolled-away or zero-sized nodes). */
export function onScreen(n: { x: number; y: number; w: number; h: number }): boolean {
  if (n.w <= 0 || n.h <= 0) return false;
  const cx = n.x + n.w / 2;
  const cy = n.y + n.h / 2;
  return cx >= 0 && cx <= 1 && cy >= 0 && cy <= 1;
}

/** An unlabelled node that still matters: clickable and checkable or selected (a gallery tile, a photo picker cell). */
const stateful = (n: A11yNode) => n.clickable && (n.checked !== undefined || n.selected === true);

/**
 * Nodes worth showing: labelled, an input field, or a clickable checkable/selected node (gallery tiles often have no
 * label); on screen and not zero-sized; duplicates (same label and centre) once.
 */
export function usefulNodes(nodes: A11yNode[]): A11yNode[] {
  const seen = new Set<string>();
  const out: A11yNode[] = [];
  for (const n of nodes) {
    const label = nodeLabel(n);
    if (!label && !n.editable && !stateful(n)) continue;
    if (!onScreen(n)) continue;
    const key = `${label}|${(n.x + n.w / 2).toFixed(3)}|${(n.y + n.h / 2).toFixed(3)}`;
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

/** A tree as a frame-shaped view for findOnFrame: no OCR, the on-screen nodes, never hidden (a tree has no pixels to hide). */
export function treeView(tree: TreeSnapshot): { ocr: OcrBox[]; a11y: A11yNode[]; hidden: false; w: number; h: number; fg?: string } {
  return { ocr: [], a11y: tree.a11y.filter(onScreen), hidden: false, w: tree.w, h: tree.h, ...(tree.fg !== undefined ? { fg: tree.fg } : {}) };
}
