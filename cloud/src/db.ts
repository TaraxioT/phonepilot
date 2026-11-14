// Lane C. D1 access for rigs, rig phones, runs, run_events and approvals (schema: migrations/0001_init.sql, 0003_rig_phones.sql).
import type { Approval, ApprovalState, Platform, Rig, Run, RunKind, RunStatus, StoredRunEvent } from "@esp-auto/contracts";
import { RunEvent } from "@esp-auto/contracts";
import { ulid } from "ulid";

export const newRunId = (): string => ulid();
export const newId = (): string => ulid();

interface RigRow { id: string; name: string; platform: Platform; created_at: number }
interface RunRow { id: string; rig_id: string; kind: RunKind; status: RunStatus; prompt: string | null; recipe_id: string | null;
  recipe_version: number | null; summary: string | null; started_at: number; ended_at: number | null }
interface ApprovalRow { id: string; run_id: string; rig_id: string; summary: string; frame_key: string | null; status: ApprovalState;
  created_at: number; decided_at: number | null }

const rig = (r: RigRow): Rig => ({ id: r.id, name: r.name, platform: r.platform, createdAt: r.created_at });
const run = (r: RunRow): Run => ({ id: r.id, rigId: r.rig_id, kind: r.kind, status: r.status, prompt: r.prompt, recipeId: r.recipe_id,
  recipeVersion: r.recipe_version, summary: r.summary, startedAt: r.started_at, endedAt: r.ended_at });
const approval = (r: ApprovalRow): Approval => ({ id: r.id, runId: r.run_id, rigId: r.rig_id, summary: r.summary, frameKey: r.frame_key,
  status: r.status, createdAt: r.created_at, decidedAt: r.decided_at });

// Rigs
/** The id of a rig's first phone (the same id migrations/0003 gave the phone of every older rig). */
export const firstPhoneId = (rigId: string): string => `ph_${rigId}`;

/**
 * Inserts the rig and its first phone (active, named after the rig). rigs.phone_token_hash is still filled (legacy
 * column, no longer read for auth).
 */
export async function insertRig(db: D1Database, r: Rig & { bridgeTokenHash: string; phoneTokenHash: string }): Promise<void> {
  const phoneId = firstPhoneId(r.id);
  await db.batch([
    db.prepare(`INSERT INTO rigs (id, name, platform, bridge_token_hash, phone_token_hash, created_at, active_phone_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(r.id, r.name, r.platform, r.bridgeTokenHash, r.phoneTokenHash, r.createdAt, phoneId),
    db.prepare("INSERT INTO rig_phones (id, rig_id, name, platform, token_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(phoneId, r.id, r.name, r.platform, r.phoneTokenHash, r.createdAt),
  ]);
}
export async function getRig(db: D1Database, id: string): Promise<Rig | null> {
  const r = await db.prepare("SELECT id, name, platform, created_at FROM rigs WHERE id = ?").bind(id).first<RigRow>();
  return r ? rig(r) : null;
}
/** Replaces the rig's bridge token hash; false when the rig doesn't exist. */
export async function setBridgeTokenHash(db: D1Database, id: string, hash: string): Promise<boolean> {
  const r = await db.prepare("UPDATE rigs SET bridge_token_hash = ? WHERE id = ?").bind(hash, id).run();
  return r.meta.changes > 0;
}
/** Corrects the rig's platform (from the phone's hello); false when the rig doesn't exist or already had it. */
export async function setRigPlatform(db: D1Database, id: string, platform: Platform): Promise<boolean> {
  const r = await db.prepare("UPDATE rigs SET platform = ? WHERE id = ? AND platform != ?").bind(platform, id, platform).run();
  return r.meta.changes > 0;
}
// Phones (several per rig, one active: migrations/0003_rig_phones.sql)
export interface RigPhone { id: string; rigId: string; name: string; platform: Platform; createdAt: number }
interface RigPhoneRow { id: string; rig_id: string; name: string; platform: Platform; created_at: number }
const rigPhone = (r: RigPhoneRow): RigPhone => ({ id: r.id, rigId: r.rig_id, name: r.name, platform: r.platform, createdAt: r.created_at });

/** The rig's phones, oldest first. */
export async function listRigPhones(db: D1Database, rigId: string): Promise<RigPhone[]> {
  const { results } = await db.prepare("SELECT id, rig_id, name, platform, created_at FROM rig_phones WHERE rig_id = ? ORDER BY created_at, id")
    .bind(rigId).all<RigPhoneRow>();
  return results.map(rigPhone);
}
/** Token hashes of the rig's phones (auth only). */
export async function rigPhoneTokenHashes(db: D1Database, rigId: string): Promise<{ id: string; hash: string }[]> {
  const { results } = await db.prepare("SELECT id, token_hash AS hash FROM rig_phones WHERE rig_id = ?").bind(rigId).all<{ id: string; hash: string }>();
  return results;
}
export async function insertRigPhone(db: D1Database, p: RigPhone & { tokenHash: string }): Promise<void> {
  await db.prepare("INSERT INTO rig_phones (id, rig_id, name, platform, token_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(p.id, p.rigId, p.name, p.platform, p.tokenHash, p.createdAt).run();
}
/** Deletes one phone of the rig; false when there was no such row. */
export async function removeRigPhoneRow(db: D1Database, rigId: string, phoneId: string): Promise<boolean> {
  const r = await db.prepare("DELETE FROM rig_phones WHERE id = ? AND rig_id = ?").bind(phoneId, rigId).run();
  return r.meta.changes > 0;
}
/** Deletes the rig and its phones (DELETE /api/rigs/:rigId; the caller checked it has no runs). */
export async function deleteRigRows(db: D1Database, rigId: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM rig_phones WHERE rig_id = ?").bind(rigId),
    db.prepare("DELETE FROM rigs WHERE id = ?").bind(rigId),
  ]);
}
/** What would be orphaned by deleting the rig: its runs and the recipe schedules that target it. */
export async function rigUsage(db: D1Database, rigId: string): Promise<{ runs: number; schedules: number }> {
  const [runs, schedules] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS c FROM runs WHERE rig_id = ?").bind(rigId).first<{ c: number }>(),
    db.prepare("SELECT COUNT(*) AS c FROM schedules WHERE rig_id = ?").bind(rigId).first<{ c: number }>(),
  ]);
  return { runs: runs?.c ?? 0, schedules: schedules?.c ?? 0 };
}
/** The rig's active phone id (null for a rig without one). */
export async function getActivePhoneId(db: D1Database, rigId: string): Promise<string | null> {
  const r = await db.prepare("SELECT active_phone_id AS id FROM rigs WHERE id = ?").bind(rigId).first<{ id: string | null }>();
  return r?.id ?? null;
}
/** Makes `phoneId` the rig's active phone; the rig's platform follows it. False when the rig doesn't exist. */
export async function setActivePhoneRow(db: D1Database, rigId: string, phoneId: string, platform: Platform): Promise<boolean> {
  const r = await db.prepare("UPDATE rigs SET active_phone_id = ?, platform = ? WHERE id = ?").bind(phoneId, platform, rigId).run();
  return r.meta.changes > 0;
}
/** Corrects one phone's platform (from its hello); false when unchanged or unknown. */
export async function setPhonePlatform(db: D1Database, phoneId: string, platform: Platform): Promise<boolean> {
  const r = await db.prepare("UPDATE rig_phones SET platform = ? WHERE id = ? AND platform != ?").bind(platform, phoneId, platform).run();
  return r.meta.changes > 0;
}

export async function listRigs(db: D1Database): Promise<Rig[]> {
  const { results } = await db.prepare("SELECT id, name, platform, created_at FROM rigs ORDER BY created_at").all<RigRow>();
  return results.map(rig);
}

// Runs
export async function insertRun(db: D1Database, r: Run): Promise<void> {
  await db.prepare(`INSERT INTO runs (id, rig_id, kind, status, prompt, recipe_id, recipe_version, summary, started_at, ended_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(r.id, r.rigId, r.kind, r.status, r.prompt, r.recipeId, r.recipeVersion, r.summary, r.startedAt, r.endedAt).run();
}
export async function getRun(db: D1Database, id: string): Promise<Run | null> {
  const r = await db.prepare("SELECT * FROM runs WHERE id = ?").bind(id).first<RunRow>();
  return r ? run(r) : null;
}
export async function listRuns(db: D1Database, rigId?: string, limit = 50): Promise<Run[]> {
  const q = rigId
    ? db.prepare("SELECT * FROM runs WHERE rig_id = ? ORDER BY started_at DESC LIMIT ?").bind(rigId, limit)
    : db.prepare("SELECT * FROM runs ORDER BY started_at DESC LIMIT ?").bind(limit);
  return (await q.all<RunRow>()).results.map(run);
}
const TERMINAL: RunStatus[] = ["succeeded", "failed", "cancelled"];
export const isTerminal = (s: RunStatus): boolean => TERMINAL.includes(s);
/** Sets status (and summary / ended_at for terminal states). Never moves a run out of a terminal state. */
export async function setRunStatus(db: D1Database, id: string, status: RunStatus, summary?: string, now = Date.now()): Promise<boolean> {
  const res = await db.prepare(`UPDATE runs SET status = ?, summary = COALESCE(?, summary), ended_at = CASE WHEN ? THEN ? ELSE ended_at END
    WHERE id = ? AND status NOT IN ('succeeded', 'failed', 'cancelled')`)
    .bind(status, summary ?? null, isTerminal(status) ? 1 : 0, now, id).run();
  return res.meta.changes > 0;
}

// Run events (seq is assigned by the rig's DeviceHub)
export async function insertRunEvent(db: D1Database, e: StoredRunEvent): Promise<void> {
  await db.prepare("INSERT OR REPLACE INTO run_events (run_id, seq, ts, json) VALUES (?, ?, ?, ?)")
    .bind(e.runId, e.seq, e.ts, JSON.stringify(e.event)).run();
}
export async function listRunEvents(db: D1Database, runId: string): Promise<StoredRunEvent[]> {
  const { results } = await db.prepare("SELECT run_id, seq, ts, json FROM run_events WHERE run_id = ? ORDER BY seq")
    .bind(runId).all<{ run_id: string; seq: number; ts: number; json: string }>();
  return results.map((r) => ({ runId: r.run_id, seq: r.seq, ts: r.ts, event: RunEvent.parse(JSON.parse(r.json)) }));
}

// Approvals
export async function insertApproval(db: D1Database, a: Approval): Promise<void> {
  await db.prepare("INSERT INTO approvals (id, run_id, rig_id, summary, frame_key, status, created_at, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(a.id, a.runId, a.rigId, a.summary, a.frameKey, a.status, a.createdAt, a.decidedAt).run();
}
export async function getApproval(db: D1Database, id: string): Promise<Approval | null> {
  const r = await db.prepare("SELECT * FROM approvals WHERE id = ?").bind(id).first<ApprovalRow>();
  return r ? approval(r) : null;
}
export async function listApprovals(db: D1Database, status?: ApprovalState): Promise<Approval[]> {
  const q = status
    ? db.prepare("SELECT * FROM approvals WHERE status = ? ORDER BY created_at DESC LIMIT 100").bind(status)
    : db.prepare("SELECT * FROM approvals ORDER BY created_at DESC LIMIT 100");
  return (await q.all<ApprovalRow>()).results.map(approval);
}
/** Moves a pending approval to `status`. Returns false when it was already decided. */
export async function decideApprovalRow(db: D1Database, id: string, status: Exclude<ApprovalState, "pending">, now = Date.now()): Promise<boolean> {
  const res = await db.prepare("UPDATE approvals SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending'").bind(status, now, id).run();
  return res.meta.changes > 0;
}

/** Moves a run from `from` to `to` only if it is currently in `from`. */
export async function setRunStatusIf(db: D1Database, id: string, from: RunStatus, to: RunStatus): Promise<boolean> {
  const res = await db.prepare("UPDATE runs SET status = ? WHERE id = ? AND status = ?").bind(to, id, from).run();
  return res.meta.changes > 0;
}
