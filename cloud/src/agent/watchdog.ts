// Lane A. The Worker-side guarantee that an agent run never stays "running" forever: the rig's AgentContainer DO tracks
// the run it started and checks it every minute (a scheduled task, so it survives DO restarts and deploys).
import { APPROVAL_TTL_MS, type Run } from "@esp-auto/contracts";
import { isTerminal, setRunStatus } from "../db.js";
import type { Env } from "../env.js";
import { hubFor } from "../hub/client.js";

export interface TrackedRun { runId: string; rigId: string; startedAt: number }

export const WATCHDOG_EVERY_S = 60;
/** Longer than the agent's own 5-minute idle watchdog, so the agent normally reports first with a better summary. */
export const STALL_MS = 10 * 60_000;
/** An approval wait posts no events; allow the approval TTL plus slack. */
export const APPROVAL_STALL_MS = APPROVAL_TTL_MS + 5 * 60_000;

/** What the DO can see of its container. `runIds` is null when healthz could not be read. */
export interface ContainerView { running: boolean; runIds: string[] | null }

export type Verdict = { kind: "done" } | { kind: "ok" } | { kind: "fail"; summary: string };

export function runVerdict(run: Run | null, view: ContainerView, lastEventAt: number | null, now: number): Verdict {
  if (!run || isTerminal(run.status)) return { kind: "done" };
  if (!view.running) {
    return { kind: "fail", summary: "The agent container stopped while the run was going (a redeploy, restart or crash), so the run did not finish." };
  }
  if (view.runIds && !view.runIds.includes(run.id)) {
    return { kind: "fail", summary: "The agent container restarted and no longer has this run, so the run did not finish." };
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
