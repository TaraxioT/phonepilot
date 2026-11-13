// Per-run tool state. One RunState per runAgent call.
import type { A11yNode, Frame, OcrBox, TreeSnapshot } from "@esp-auto/contracts";
import { type TreeSupport, treeView, usefulNodes } from "@esp-auto/core";

/**
 * The latest screen Claude was told about: a screenshot (with OCR and maybe a layout) or a layout read from the
 * accessibility tree alone. Pointer tools measure pixels against its w×h; the approval gate and tap_text read its text.
 */
export interface Observation {
  source: "image" | "tree";
  w: number;
  h: number;
  ocr: OcrBox[];
  a11y?: A11yNode[];
  hidden?: boolean;
  fg?: string;
}

/** The useful layout nodes of the last observation that had a layout, for diffs. */
export interface LayoutSnapshot { fg?: string; w: number; h: number; nodes: A11yNode[] }

export class RunState {
  /** Most recent frame whose image Claude was shown (approvals attach its frameKey). */
  lastFrame: Frame | undefined;
  /** Most recent screen Claude was told about, image or layout. */
  observation: Observation | undefined;
  /** Layout last shown to Claude (full list or diff), the base of the next diff. */
  prevLayout: LayoutSnapshot | undefined;
  /** Whether the phone answers trees and phone-side waits; shared with performAction for the whole run. */
  readonly support: TreeSupport = {};
  /** Set by request_approval (task A3): lets exactly one following pointer action through the gate. */
  approvedToken: string | null = null;
  /** Set by the finish tool; runAgent prefers it over the SDK result. */
  finish: { outcome: "succeeded" | "failed"; summary: string } | undefined;

  /** Set when retries for an offline phone or bridge ran out; cleared by the next tool call that reaches them. */
  offline: { code: "phone_offline" | "bridge_offline"; summary: string } | undefined;

  /** Last time the run showed signs of life (an SDK message, a tool starting or ending, an approval poll). */
  lastProgressAt = Date.now();

  touch(now = Date.now()): void {
    this.lastProgressAt = now;
  }

  /** Pixel space of tap, long_press and swipe: the size of the last image, or of the screen when the last look was a layout. */
  get space(): { w: number; h: number; source: "image" | "tree" } | undefined {
    const o = this.observation;
    return o ? { w: o.w, h: o.h, source: o.source } : undefined;
  }

  /** Records a frame whose image was returned to Claude. */
  shown(frame: Frame): void {
    this.lastFrame = frame;
    this.observation = { source: "image", w: frame.w, h: frame.h, ocr: frame.ocr,
      ...(frame.a11y ? { a11y: frame.a11y } : {}), ...(frame.hidden !== undefined ? { hidden: frame.hidden } : {}), ...(frame.fg ? { fg: frame.fg } : {}) };
    this.prevLayout = frame.a11y ? { ...(frame.fg ? { fg: frame.fg } : {}), w: frame.w, h: frame.h, nodes: usefulNodes(frame.a11y) } : undefined;
  }

  /** Records a tree Claude was told about as text (no image). */
  observed(tree: TreeSnapshot): void {
    const v = treeView(tree);
    this.observation = { source: "tree", w: tree.w, h: tree.h, ocr: [], a11y: v.a11y, ...(tree.fg ? { fg: tree.fg } : {}) };
    this.prevLayout = { ...(tree.fg ? { fg: tree.fg } : {}), w: tree.w, h: tree.h, nodes: usefulNodes(tree.a11y) };
  }
}
