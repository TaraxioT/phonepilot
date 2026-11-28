// Per-run tool state. One RunState per runAgent call.
import type { A11yNode, Frame, OcrBox, TreeSnapshot } from "@phonepilot/contracts";
import { type TreeSupport, treeView, usefulNodes, viewSize } from "@phonepilot/core";
import type { OwnerAction } from "../userActions.js";

/**
 * The latest screen Claude was told about: a screenshot (with OCR and maybe a layout) or a layout read from the
 * accessibility tree alone. w×h is the size of what was read (image px or screen px), used only for the landscape check;
 * coordinates Claude sees and gives are always in the run's view space (RunState.view). The approval gate and tap_text
 * read its text.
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

/** The useful layout nodes of the last observation that had a layout, for diffs. w×h is the view space. */
export interface LayoutSnapshot { fg?: string; w: number; h: number; nodes: A11yNode[] }

export class RunState {
  /**
   * The run's one pixel space: the phone screen scaled so its longest side is 1024 (1440×3200 → 461×1024). Every
   * observation reports coordinates in it and every pointer tool takes it. Fixed the first time a size is known (the hub
   * status at start, else the first tree or screenshot) and never changed afterwards.
   */
  view: { w: number; h: number } | undefined;
  /** Most recent frame whose image Claude was shown (approvals attach its frameKey). */
  lastFrame: Frame | undefined;
  /** Most recent screen Claude was told about, image or layout. */
  observation: Observation | undefined;
  /** Layout last shown to Claude (full list or diff), the base of the next diff. */
  prevLayout: LayoutSnapshot | undefined;
  /** What the phone supports (trees and waits, direct launch); shared with performAction for the whole run. */
  readonly support: TreeSupport = {};
  /** Set by request_approval (task A3): lets exactly one following pointer action through the gate. */
  approvedToken: string | null = null;
  /** Set by the finish tool; runAgent prefers it over the SDK result. */
  finish: { outcome: "succeeded" | "failed"; summary: string } | undefined;
  /** Phone tool calls this run, finish excluded: a run that gives up before any of them has not looked at the phone. */
  phoneCalls = 0;
  /** Set when finish turned down a failure that came before any phone tool call; the next failure is accepted. */
  blindFailureNudged = false;

  /**
   * Set when retries for an offline phone or Clicker ran out, or the hub said needs_clicker; cleared by the next tool call
   * that reaches them. The summary is what the user reads when the run ends on it.
   */
  offline: { code: "phone_offline" | "bridge_offline" | "needs_clicker"; summary: string } | undefined;

  /**
   * What the person did on the phone by hand since the AI was last told (USER_ACTIONS_HEADER on the hub's answers), oldest
   * first. The hub client adds to it; the phone tools' wrapper drains it after each tool call.
   */
  private ownerActions: OwnerAction[] = [];
  /**
   * True once the person used the phone after the last look: observation and prevLayout were dropped, so pointer tools,
   * tap_text and the approval gate wait for a fresh look, and the next layout is a full list rather than a diff.
   * Cleared by the next look.
   */
  viewStale = false;

  addOwnerActions(actions: OwnerAction[]): void {
    if (actions.length) this.ownerActions.push(...actions);
  }

  /** The queued owner actions (oldest first), emptying the queue. */
  takeOwnerActions(): OwnerAction[] {
    const out = this.ownerActions;
    this.ownerActions = [];
    return out.sort((a, b) => a.ts - b.ts);
  }

  /** The person changed the screen: what the AI last saw no longer describes it. The view space itself stays. */
  invalidateView(): void {
    this.observation = undefined;
    this.prevLayout = undefined;
    this.viewStale = true;
  }

  /** Last time the run showed signs of life (an SDK message, a tool starting or ending, an approval poll). */
  lastProgressAt = Date.now();

  touch(now = Date.now()): void {
    this.lastProgressAt = now;
  }

  /** Fixes the view space from a screen or image size (any scale, same aspect) unless it is already fixed; returns it. */
  ensureView(size: { w: number; h: number }): { w: number; h: number } {
    this.view ??= viewSize(size);
    return this.view;
  }

  /** Records a frame whose image was returned to Claude. */
  shown(frame: Frame): void {
    const view = this.ensureView(frame);
    this.viewStale = false;
    this.lastFrame = frame;
    this.observation = { source: "image", w: frame.w, h: frame.h, ocr: frame.ocr,
      ...(frame.a11y ? { a11y: frame.a11y } : {}), ...(frame.hidden !== undefined ? { hidden: frame.hidden } : {}), ...(frame.fg ? { fg: frame.fg } : {}) };
    this.prevLayout = frame.a11y ? { ...(frame.fg ? { fg: frame.fg } : {}), ...view, nodes: usefulNodes(frame.a11y) } : undefined;
  }

  /** Records a tree Claude was told about as text (no image). */
  observed(tree: TreeSnapshot): void {
    const view = this.ensureView(tree);
    this.viewStale = false;
    const v = treeView(tree);
    this.observation = { source: "tree", w: tree.w, h: tree.h, ocr: [], a11y: v.a11y, ...(tree.fg ? { fg: tree.fg } : {}) };
    this.prevLayout = { ...(tree.fg ? { fg: tree.fg } : {}), ...view, nodes: usefulNodes(tree.a11y) };
  }
}
