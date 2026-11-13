// Rides out a brief phone or bridge disconnect (a network blip, the phone app reconnecting) instead of ending the run.
import { hubErrorCode } from "@esp-auto/contracts";

/** Waits between attempts: about 44 s in all before giving up. */
export const RECONNECT_BACKOFF_MS = [2000, 4000, 8000, 15000, 15000] as const;

export type OfflineCode = "phone_offline" | "bridge_offline";

export function offlineCode(code: string | null | undefined): OfflineCode | null {
  return code === "phone_offline" || code === "bridge_offline" ? code : null;
}

/** An attempt either produced a value or found the phone/bridge offline (anything else should throw or be a value). */
export type Attempt<T> = { value: T } | { offline: OfflineCode; detail: string };

/** Runs a hub call; phone_offline/bridge_offline become `{ offline }`, other errors propagate. */
export async function attemptHub<T>(fn: () => Promise<T>): Promise<Attempt<T>> {
  try {
    return { value: await fn() };
  } catch (e) {
    const code = offlineCode(hubErrorCode(e));
    if (!code) throw e;
    return { offline: code, detail: e instanceof Error ? e.message : String(e) };
  }
}

const who = (code: OfflineCode) => (code === "phone_offline" ? "phone" : "bridge");
const secs = (ms: number) => `${Math.round(ms / 1000)} s`;

export type Reconnected<T> =
  | { ok: true; value: T; note: string | null }
  | { ok: false; code: OfflineCode; detail: string; message: string };

export interface ReconnectEnv {
  sleep(ms: number): Promise<void>;
  /** A short user-visible line between attempts. */
  notify?(text: string): Promise<void>;
}

/**
 * Tries `attempt` until it is not offline, waiting RECONNECT_BACKOFF_MS between tries. `note` (when it recovered) tells
 * the model the phone or bridge was reconnecting; `message` (when it gave up) tells it to finish failed.
 */
export async function withReconnect<T>(env: ReconnectEnv, attempt: () => Promise<Attempt<T>>): Promise<Reconnected<T>> {
  let waited = 0;
  let first: OfflineCode | null = null;
  for (let i = 0; ; i++) {
    const r = await attempt();
    if ("value" in r) {
      const note = first ? `The ${who(first)} was reconnecting (${first}) and came back after ${secs(waited)}.` : null;
      return { ok: true, value: r.value, note };
    }
    first ??= r.offline;
    const wait = RECONNECT_BACKOFF_MS[i];
    if (wait === undefined) {
      const message = `${r.offline}: the ${who(r.offline)} did not reconnect within ${secs(waited)} (retried after `
        + `${RECONNECT_BACKOFF_MS.map((ms) => ms / 1000).join(", ")} s). Last error: ${r.detail}`;
      return { ok: false, code: r.offline, detail: r.detail, message };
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
