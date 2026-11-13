// Lane A. The Worker-side guarantee that an agent run never stays "running" forever: the AgentRunner DO tracks every
// run the local runner accepted and checks them every minute (a DO alarm, so it survives DO restarts and deploys).
import { APPROVAL_TTL_MS, RUNNER_STALE_MS, type Run } from "@esp-auto/contracts";
import { isTerminal, setRunStatus } from "../db.js";
import type { Env } from "../env.js";
import { hubFor } from "../hub/client.js";

export interface TrackedRun { runId: string; rigId: string; startedAt: number }

export const WATCHDOG_EVERY_S = 60;
/** Longer than the agent's own 5-minute idle watchdog, so the agent normally reports first with a better summary. */
export const STALL_MS = 10 * 60_000;
/** An approval wait posts no events; allow the approval TTL plus slack. */
export const APPROVAL_STALL_MS = APPROVAL_TTL_MS + 5 * 60_000;

/**
 * What the DO can see of the local runner. `lastSeenAt` is the last time it heard from the runner (any message or
 * ping), null when it never has. `runIds` is what the runner last reported running, null when it never reported.
 * A missing socket alone is not "gone": the runner reconnects after a Wi-Fi blip and its runs keep reporting over HTTP.
 */
export interface RunnerView { lastSeenAt: number | null; runIds: string[] | null }

export type Verdict = { kind: "done" } | { kind: "ok" } | { kind: "fail"; summary: string };

export function runVerdict(run: Run | null, view: RunnerView, lastEventAt: number | null, now: number, staleMs = RUNNER_STALE_MS): Verdict {
  if (!run || isTerminal(run.status)) return { kind: "done" };
  if (view.lastSeenAt === null || now - view.lastSeenAt > staleMs) {
    const silent = view.lastSeenAt === null ? "" : ` (no word from it for ${Math.max(1, Math.round((now - view.lastSeenAt) / 60_000))} min)`;
    return { kind: "fail", summary: `The local agent runner went offline${silent} while the run was going, so the run did not finish.` };
  }
  if (view.runIds && !view.runIds.includes(run.id)) {
    return { kind: "fail", summary: "The local runner restarted and no longer has this run, so the run did not finish." };
  }
  const idle = now - (lastEventAt ?? run.startedAt);
  const limit = run.status === "waiting_approval" ? APPROVAL_STALL_MS : STALL_MS;
  if (idle > limit) {
    return { kind: "fail", summary: `The run made no progress for ${Math.round(idle / 60_000)} min, so it was stopped.` };
  }
  return { kind: "ok" };
}

export async function lastEventAt(db: D1Database, runId: string): Promise<number | null> {
  const row = await db.prepare("SELECT MAX(ts) AS ts FROM run_events WHERE run_id = ?").bind(runId).first<{ ts: number | null }>();
  return row?.ts ?? null;
}

/** Marks the run failed with a done event and frees the rig. False when the run had already ended. */
export async function failAgentRun(env: Env, rigId: string, runId: string, summary: string): Promise<boolean> {
  const hub = hubFor(env, rigId);
  const changed = await setRunStatus(env.DB, runId, "failed", summary);
  if (changed) {
    await hub.appendRunEvent(runId, { type: "done", outcome: "failed", summary })
      .catch((e: unknown) => console.error("watchdog: done event for", runId, "not stored", e));
  }
  await hub.releaseRun(runId);
  return changed;
}
