// Rides out a brief phone or Clicker disconnect (a network blip, the phone app reconnecting) instead of ending the run.
// needs_clicker is never retried: the phone has no attached Clicker serving it, and only the user can change that.
import { hubErrorCode } from "@phonepilot/contracts";

/** Waits between attempts: about 44 s in all before giving up. */
export const RECONNECT_BACKOFF_MS = [2000, 4000, 8000, 15000, 15000] as const;

export type OfflineCode = "phone_offline" | "bridge_offline";
/** Why a hub call could not get through: offline (retried for a while) or needs_clicker (not retried). */
export type LostCode = OfflineCode | "needs_clicker";

export function offlineCode(code: string | null | undefined): OfflineCode | null {
  return code === "phone_offline" || code === "bridge_offline" ? code : null;
}

/** An attempt either produced a value or could not reach the phone or its Clicker (anything else throws or is a value). */
export type Attempt<T> = { value: T } | { offline: LostCode; detail: string };

/** Runs a hub call; phone_offline, bridge_offline and needs_clicker become `{ offline }`, other errors propagate. */
export async function attemptHub<T>(fn: () => Promise<T>): Promise<Attempt<T>> {
  try {
    return { value: await fn() };
  } catch (e) {
    const raw = hubErrorCode(e);
    const code: LostCode | null = raw === "needs_clicker" ? raw : offlineCode(raw);
    if (!code) throw e;
    return { offline: code, detail: e instanceof Error ? e.message : String(e) };
  }
}

/** The user-facing name of what went offline. */
const who = (code: OfflineCode) => (code === "phone_offline" ? "phone" : "Phonepilot Keyboard");
const secs = (ms: number) => `${Math.round(ms / 1000)} s`;

/**
 * The plain-English summary for a run that cannot go on because of its Clicker, or null for any other code. `waitedMs`
 * is how long the tools waited for an offline Clicker.
 */
export function clickerSummary(code: LostCode, waitedMs = 0): string | null {
  if (code === "needs_clicker") return "The Phonepilot Keyboard isn't attached to this phone any more. Attach it and try again.";
  if (code === "bridge_offline") {
    return `The Phonepilot Keyboard is offline${waitedMs ? ` (it did not come back within ${secs(waitedMs)})` : ""}. `
      + "Check that it is plugged in and on Wi-Fi, then try again.";
  }
  return null;
}

export type Reconnected<T> =
  | { ok: true; value: T; note: string | null }
  | { ok: false; code: LostCode | "cancelled"; detail: string; message: string; waitedMs: number };

/** The give-up message when the run was stopped (cancel, watchdog, shutdown) between attempts. */
export const CANCELLED_MESSAGE = "cancelled: the run was stopped; nothing more was sent.";

export interface ReconnectEnv {
  sleep(ms: number): Promise<void>;
  /** A short user-visible line between attempts. */
  notify?(text: string): Promise<void>;
  /** The run's cancel / stop signal: once it fired, no further attempt is made. */
  signal?: AbortSignal;
  /**
   * Brings the phone up (screen on, unlocked, screen sharing started; the hub's wake route). Tried once before giving up
   * on phone_offline; it throws when the phone could not be brought up.
   */
  wake?(): Promise<unknown>;
}

/**
 * Tries `attempt` until it is not offline, waiting RECONNECT_BACKOFF_MS between tries. `note` (when it recovered) tells
 * the model the phone or Clicker was reconnecting; `message` (when it gave up) says why. needs_clicker gives up at once,
 * and so does a stopped run (`cancelled`): nothing is sent after the signal fired. A phone still offline after the
 * backoff is woken once (env.wake) and tried one last time before giving up.
 */
export async function withReconnect<T>(env: ReconnectEnv, attempt: () => Promise<Attempt<T>>): Promise<Reconnected<T>> {
  let waited = 0;
  let first: OfflineCode | null = null;
  /** null = no wake tried; "" = a wake succeeded; else why it failed. */
  let wake: string | null = null;
  for (let i = 0; ; i++) {
    if (env.signal?.aborted) return { ok: false, code: "cancelled", detail: "the run was stopped", message: CANCELLED_MESSAGE, waitedMs: waited };
    const r = await attempt();
    if ("value" in r) {
      const how = wake === "" ? " after it was woken" : "";
      const note = first ? `The ${who(first)} was reconnecting (${first}) and came back${how} after ${secs(waited)}.` : null;
      return { ok: true, value: r.value, note };
    }
    if (r.offline === "needs_clicker") {
      return { ok: false, code: r.offline, detail: r.detail, message: `needs_clicker: ${clickerSummary(r.offline)} (${r.detail})`, waitedMs: waited };
    }
    first ??= r.offline;
    const wait = RECONNECT_BACKOFF_MS[i];
    if (wait === undefined && r.offline === "phone_offline" && env.wake && wake === null) {
      // The phone may only be dark, locked or not sharing its screen: bring it up once, then try one last time.
      try {
        await env.notify?.("The phone is still offline; trying to wake it.");
      } catch {
        // a lost notice must not stop the wake
      }
      const started = Date.now();
      try {
        await env.wake();
        wake = "";
      } catch (e) {
        wake = e instanceof Error ? e.message : String(e);
      }
      waited += Date.now() - started;
      if (wake === "") continue;
    }
    if (wait === undefined) {
      const woke = wake === null ? "" : wake === "" ? " It was woken once and still did not answer." : ` Waking it failed too: ${wake}.`;
      const message = `${r.offline}: the ${who(r.offline)} did not reconnect within ${secs(waited)} (retried after `
        + `${RECONNECT_BACKOFF_MS.map((ms) => ms / 1000).join(", ")} s).${woke} Last error: ${r.detail}`;
      return { ok: false, code: r.offline, detail: r.detail, message, waitedMs: waited };
    }
    try {
      await env.notify?.(`The ${who(r.offline)} is reconnecting (${r.offline}); trying again in ${secs(wait)}.`);
    } catch {
      // a lost notice must not stop the retry
    }
    await env.sleep(wait);
    waited += wait;
  }
}
