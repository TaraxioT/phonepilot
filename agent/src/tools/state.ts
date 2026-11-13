// Per-run tool state. One RunState per runAgent call.
import type { Frame } from "@esp-auto/contracts";

export class RunState {
  /** Most recent frame any tool looked at (OCR for the approval gate, orientation for pointer actions). */
  lastFrame: Frame | undefined;
  /** Pixel size of the most recent image Claude was shown; pointer tools read coordinates in this space. */
  image: { w: number; h: number } | undefined;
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

  /** Records a frame whose image was returned to Claude. */
  shown(frame: Frame): void {
    this.lastFrame = frame;
    this.image = { w: frame.w, h: frame.h };
  }
}
