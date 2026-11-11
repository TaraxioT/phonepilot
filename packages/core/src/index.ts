// Lane R (Task R1) implements these. Signatures are fixed by the plan.
import type { Action, ActionError, Frame, HubClient, OcrBox, Platform, PointerMode } from "@esp-auto/contracts";

export interface ActionEnv {
  hub: HubClient;
  platform: Platform;
  /** Callers fill this from RigStatus.bridge.mode. */
  pointerMode: PointerMode;
  params?: Record<string, string>;
  runId?: string;
  sleep(ms: number): Promise<void>;
  lastFrame?: Frame;
}

export type ActionResult =
  | { ok: true; frame?: Frame }
  | { ok: false; error: ActionError; detail: string; frame?: Frame };

const notImplemented = (): never => {
  throw new Error("not_implemented");
};

export function performAction(_action: Action, _env: ActionEnv): Promise<ActionResult> {
  return notImplemented();
}

/** Case-insensitive, whitespace collapsed; exact matches first; ties top-to-bottom then left-to-right. */
export function findText(_ocr: OcrBox[], _text: string, _occurrence = 1): OcrBox | null {
  return notImplemented();
}

/** Global Constraints keyword list and the 0.08 proximity rule. */
export function approvalGate(_i: { target: { x: number; y: number } | null; text?: string; ocr: OcrBox[] }): { required: boolean; keyword?: string } {
  return notImplemented();
}

export function pxToNorm(_p: { x: number; y: number }, _frame: { w: number; h: number }): { x: number; y: number } {
  return notImplemented();
}

export function normToPx(_p: { x: number; y: number }, _frame: { w: number; h: number }): { x: number; y: number } {
  return notImplemented();
}

/** {{name}} substitution; throws on an unknown param. */
export function renderParams(_text: string, _params: Record<string, string>): string {
  return notImplemented();
}
