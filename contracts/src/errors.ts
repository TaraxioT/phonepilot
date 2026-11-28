// How hub failures reach callers. DeviceHub (DO RPC) and /internal/* (HTTP) both use these codes.
//
// Rules:
// - sendCommand resolves with a DeviceAck whenever the bridge answered (ok:false + AckError is NOT a HubError).
//   It rejects with a HubError only when there is no ack to return: bridge_offline, paused, busy (rate limit),
//   or timeout (no ack within 5000 ms + expected duration).
// - getFrame rejects with phone_offline when there is no phone socket, the app answers frame_err "not_broadcasting",
//   or no frame arrives within 5000 ms + settleMs. frame_err "too_large" / "internal" → internal.
// - setClipboard rejects with unsupported_on_platform on ios rigs, phone_offline when the phone is gone.
// - Over Workers RPC only an Error's name and message survive, so the code is the message prefix: "<code>: <detail>".
//   Use hubErrorCode(e) on the receiving side, never instanceof.
// - needs_clicker: a task, routine or command for a phone without an attached Clicker that is serving it now.
// - runner_offline: an agent or repair run could not start because no local runner is connected (contracts/src/runner.ts).
// - Over HTTP (/internal/*, /api/*) errors are JSON ApiError { error: <code>, detail? } with HUB_ERROR_STATUS[code].
import { z } from "zod";

export const HubErrorCode = z.enum(["bridge_offline", "phone_offline", "paused", "busy", "timeout", "unsupported_on_platform",
  "bad_request", "unauthorized", "not_found", "not_implemented", "internal", "runner_offline",
  /** The phone has no attached, active Clicker, so the AI can't work on it. */
  "needs_clicker",
  /** The phone is locked and could not be unlocked (no unlock code on the Clicker, the code was refused, or too many tries). */
  "phone_locked"]);
export type HubErrorCode = z.infer<typeof HubErrorCode>;

export const HUB_ERROR_STATUS: Record<HubErrorCode, number> = {
  bad_request: 400, unauthorized: 401, not_found: 404, paused: 409, busy: 429, unsupported_on_platform: 422,
  internal: 500, not_implemented: 501, bridge_offline: 503, phone_offline: 503, runner_offline: 503, timeout: 504,
  needs_clicker: 409, phone_locked: 409,
};

export class HubError extends Error {
  readonly code: HubErrorCode;
  constructor(code: HubErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "HubError";
    this.code = code;
  }
}

/** Recovers the code from a HubError, an RPC-flattened Error, or an ApiError body; null when it isn't one. */
export function hubErrorCode(e: unknown): HubErrorCode | null {
  if (e instanceof HubError) return e.code;
  const text = e instanceof Error ? e.message : typeof e === "object" && e && "error" in e && typeof e.error === "string" ? e.error : null;
  if (text === null) return null;
  const parsed = HubErrorCode.safeParse(text.split(":", 1)[0]!.trim());
  return parsed.success ? parsed.data : null;
}

export const ApiError = z.object({ error: z.string(), detail: z.string().optional() });
export type ApiError = z.infer<typeof ApiError>;
