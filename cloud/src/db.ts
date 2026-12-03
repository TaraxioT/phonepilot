// Lane C. D1 access for rigs (Clickers), phones, runs, run_events and approvals (schema: migrations/0001–0005).
import type { Approval, ApprovalState, Platform, Rig, Run, RunKind, RunStatus, StoredRunEvent } from "@phonepilot/contracts";
import { ClickerHw, RunEvent, SetupProgress } from "@phonepilot/contracts";
import { ulid } from "ulid";

export const newRunId = (): string => ulid();
export const newId = (): string => ulid();

interface RigRow { id: string; name: string; platform: Platform; created_at: number }
interface RunRow { id: string; rig_id: string; kind: RunKind; status: RunStatus; prompt: string | null; recipe_id: string | null;
  recipe_version: number | null; summary: string | null; started_at: number; ended_at: number | null; phone_id?: string | null;
  phone_name?: string | null }
interface ApprovalRow { id: string; run_id: string; rig_id: string; summary: string; frame_key: string | null; status: ApprovalState;
  created_at: number; decided_at: number | null }

const rig = (r: RigRow): Rig => ({ id: r.id, name: r.name, platform: r.platform, createdAt: r.created_at });
const run = (r: RunRow): Run => ({ id: r.id, rigId: r.rig_id, kind: r.kind, status: r.status, prompt: r.prompt, recipeId: r.recipe_id,
  recipeVersion: r.recipe_version, summary: r.summary, startedAt: r.started_at, endedAt: r.ended_at, phoneId: r.phone_id ?? null,
  phoneName: r.phone_name ?? null });
const approval = (r: ApprovalRow): Approval => ({ id: r.id, runId: r.run_id, rigId: r.rig_id, summary: r.summary, frameKey: r.frame_key,
  status: r.status, createdAt: r.created_at, decidedAt: r.decided_at });

// Rigs (= Clickers: rigs.id is the id the firmware knows as rigId)
/** The id of a legacy rig's first phone (the same id migrations/0003 gave the phone of every older rig). */
export const firstPhoneId = (rigId: string): string => `ph_${rigId}`;

/**
 * Legacy POST /api/rigs: a Clicker plus its first phone (attached, active, named after the rig). rigs.phone_token_hash is
 * still filled (legacy column, never read for auth).
 */
export async function insertRig(db: D1Database, r: Rig & { bridgeTokenHash: string; phoneTokenHash: string }): Promise<void> {
  const phoneId = firstPhoneId(r.id);
  await db.batch([
    db.prepare(`INSERT INTO rigs (id, name, platform, bridge_token_hash, phone_token_hash, created_at, active_phone_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(r.id, r.name, r.platform, r.bridgeTokenHash, r.phoneTokenHash, r.createdAt, phoneId),
    db.prepare(`INSERT INTO phones (id, name, platform, token_hash, clicker_id, attach_state, setup_json, created_at)
      VALUES (?, ?, ?, ?, ?, 'attached', '{}', ?)`).bind(phoneId, r.name, r.platform, r.phoneTokenHash, r.id, r.createdAt),
  ]);
}
/**
 * A Clicker created from a phone (POST /app/clickers): no legacy phone token (empty hash, matches nothing), served phone
 * = `activePhoneId`, platform = that phone's (rigs.platform follows the active phone).
 */
export async function insertClicker(db: D1Database, c: { id: string; platform: Platform; bridgeTokenHash: string; createdAt: number;
  activePhoneId: string | null }): Promise<void> {
  await db.prepare(`INSERT INTO rigs (id, name, platform, bridge_token_hash, phone_token_hash, created_at, active_phone_id)
    VALUES (?, 'Phonepilot Keyboard', ?, ?, '', ?, ?)`).bind(c.id, c.platform, c.bridgeTokenHash, c.createdAt, c.activePhoneId).run();
}
/**
 * True when `clickerId` is a Clicker created for setup (insertClicker: empty legacy phone token, so never a POST /api/rigs
 * rig) whose hello was never stored (fw NULL; setClickerHello writes it on its first hello) and no phone other than
 * `phoneId` is attached to it. The caller also checks the hub never saw a bridge socket.
 */
export async function isUnusedSetupClicker(db: D1Database, clickerId: string, phoneId: string): Promise<boolean> {
  const r = await db.prepare(`SELECT 1 AS ok FROM rigs WHERE id = ? AND fw IS NULL AND phone_token_hash = ''
    AND NOT EXISTS (SELECT 1 FROM phones WHERE clicker_id = rigs.id AND id != ?)`).bind(clickerId, phoneId).first<{ ok: number }>();
  return r !== null;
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
/** Corrects the rig's platform (it follows the active phone); false when the rig doesn't exist or already had it. */
export async function setRigPlatform(db: D1Database, id: string, platform: Platform): Promise<boolean> {
  const r = await db.prepare("UPDATE rigs SET platform = ? WHERE id = ? AND platform != ?").bind(platform, id, platform).run();
  return r.meta.changes > 0;
}

/** A Clicker's row: the served phone and what its last hello said (migrations/0004). */
export interface ClickerRow { id: string; createdAt: number; activePhoneId: string | null; clickerName: string | null; fw: string | null;
  hw: ClickerHw | null }
interface ClickerDbRow { id: string; created_at: number; active_phone_id: string | null; clicker_name: string | null; fw: string | null;
  hw_json: string | null }
const parseHw = (json: string | null): ClickerHw | null => {
  if (!json) return null;
  try {
    const parsed = ClickerHw.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};
const clickerRow = (r: ClickerDbRow): ClickerRow => ({ id: r.id, createdAt: r.created_at, activePhoneId: r.active_phone_id,
  clickerName: r.clicker_name, fw: r.fw, hw: parseHw(r.hw_json) });
const CLICKER_COLS = "id, created_at, active_phone_id, clicker_name, fw, hw_json";

export async function getClicker(db: D1Database, id: string): Promise<ClickerRow | null> {
  const r = await db.prepare(`SELECT ${CLICKER_COLS} FROM rigs WHERE id = ?`).bind(id).first<ClickerDbRow>();
  return r ? clickerRow(r) : null;
}
/** Every Clicker, oldest first. */
export async function listClickers(db: D1Database): Promise<ClickerRow[]> {
  const { results } = await db.prepare(`SELECT ${CLICKER_COLS} FROM rigs ORDER BY created_at, id`).all<ClickerDbRow>();
  return results.map(clickerRow);
}
/** Stores what a bridge hello said (name only when the hello carries one: fw ≥ 0.3.0). */
export async function setClickerHello(db: D1Database, id: string, h: { name: string | null; fw: string; hw: ClickerHw | null }): Promise<void> {
  await db.prepare("UPDATE rigs SET clicker_name = COALESCE(?, clicker_name), fw = ?, hw_json = COALESCE(?, hw_json) WHERE id = ?")
    .bind(h.name, h.fw, h.hw ? JSON.stringify(h.hw) : null, id).run();
}
/** The Clicker's served phone (null = serving none). */
export async function getActivePhoneId(db: D1Database, rigId: string): Promise<string | null> {
  const r = await db.prepare("SELECT active_phone_id AS id FROM rigs WHERE id = ?").bind(rigId).first<{ id: string | null }>();
  return r?.id ?? null;
}
/** Makes `phoneId` the Clicker's served phone; the rig's platform follows it. False when the rig doesn't exist. */
export async function setActivePhoneRow(db: D1Database, rigId: string, phoneId: string, platform: Platform): Promise<boolean> {
  const r = await db.prepare("UPDATE rigs SET active_phone_id = ?, platform = ? WHERE id = ?").bind(phoneId, platform, rigId).run();
  return r.meta.changes > 0;
}
/** The Clicker serves no phone any more ("not attached") when it served `phoneId`. */
export async function clearActivePhoneIf(db: D1Database, rigId: string, phoneId: string): Promise<boolean> {
  const r = await db.prepare("UPDATE rigs SET active_phone_id = NULL WHERE id = ? AND active_phone_id = ?").bind(rigId, phoneId).run();
  return r.meta.changes > 0;
}
/** Deletes a legacy rig with its phones (DELETE /api/rigs/:rigId; the caller checked it has no runs). */
export async function deleteRigRows(db: D1Database, rigId: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM phones WHERE clicker_id = ?").bind(rigId),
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
export async function listRigs(db: D1Database): Promise<Rig[]> {
  const { results } = await db.prepare("SELECT id, name, platform, created_at FROM rigs ORDER BY created_at").all<RigRow>();
  return results.map(rig);
}

// Phones (migrations/0004_phones_first.sql): a phone's own identity; its hub is its Clicker or "phone:<id>".
export type AttachState = "pending" | "attached";
export interface PhoneRow { id: string; name: string; platform: Platform; clickerId: string | null; attachState: AttachState | null;
  setup: SetupProgress; createdAt: number; lastSeen: number | null;
  /** migrations/0005: whether ENTER follows the unlock code (null = no code saved through this server). Never the code. */
  unlockEnter: boolean | null;
  /** migrations/0005: the learned Start Broadcast point (iPhone), normalised; null = not learned. */
  sharePoint: { x: number; y: number } | null;
  /**
   * migrations/0006: the hub may switch this iPhone's AssistiveTouch on and off itself (hands). Off unless the owner
   * turned it on (hands_auto = 1); NULL, the migration's old "yes", now reads as off (2026-12-03: the Shortcuts approach is
   * disabled by default; owners keep AssistiveTouch on).
   */
  handsAuto: boolean }
interface PhoneDbRow { id: string; name: string; platform: Platform; clicker_id: string | null; attach_state: AttachState | null;
  setup_json: string; created_at: number; last_seen: number | null; unlock_enter: number | null; share_x: number | null; share_y: number | null;
  hands_auto: number | null }
const parseSetup = (json: string): SetupProgress => {
  try {
    const parsed = SetupProgress.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
};
const phoneRow = (r: PhoneDbRow): PhoneRow => ({ id: r.id, name: r.name, platform: r.platform, clickerId: r.clicker_id,
  attachState: r.attach_state === "pending" || r.attach_state === "attached" ? r.attach_state : null, setup: parseSetup(r.setup_json),
  createdAt: r.created_at, lastSeen: r.last_seen, unlockEnter: r.unlock_enter === null || r.unlock_enter === undefined ? null : r.unlock_enter !== 0,
  sharePoint: r.share_x != null && r.share_y != null ? { x: r.share_x, y: r.share_y } : null, handsAuto: r.hands_auto === 1 });
const PHONE_COLS = "id, name, platform, clicker_id, attach_state, setup_json, created_at, last_seen, unlock_enter, share_x, share_y, hands_auto";

export const PHONE_HUB_PREFIX = "phone:";
/** The hub a phone belongs to: its Clicker, or a hub of its own (decisions D-4). */
export const hubIdOf = (p: { id: string; clickerId: string | null }): string => p.clickerId ?? `${PHONE_HUB_PREFIX}${p.id}`;
/** The phone id of a phone-only hub name, or null for a Clicker hub. */
export const phoneIdOfHub = (hubId: string): string | null => (hubId.startsWith(PHONE_HUB_PREFIX) ? hubId.slice(PHONE_HUB_PREFIX.length) : null);
export const newPhoneId = (): string => `ph_${ulid()}`;

export async function insertPhone(db: D1Database, p: { id: string; name: string; platform: Platform; tokenHash: string; createdAt: number;
  clickerId?: string | null; attachState?: AttachState | null }): Promise<void> {
  await db.prepare(`INSERT INTO phones (id, name, platform, token_hash, clicker_id, attach_state, setup_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, '{}', ?)`)
    .bind(p.id, p.name, p.platform, p.tokenHash, p.clickerId ?? null, p.attachState ?? null, p.createdAt).run();
}
export async function getPhone(db: D1Database, id: string): Promise<PhoneRow | null> {
  const r = await db.prepare(`SELECT ${PHONE_COLS} FROM phones WHERE id = ?`).bind(id).first<PhoneDbRow>();
  return r ? phoneRow(r) : null;
}
/** The phone whose token hashes to `tokenHash` (unique index phones_token). */
export async function getPhoneByTokenHash(db: D1Database, tokenHash: string): Promise<PhoneRow | null> {
  const r = await db.prepare(`SELECT ${PHONE_COLS} FROM phones WHERE token_hash = ?`).bind(tokenHash).first<PhoneDbRow>();
  return r ? phoneRow(r) : null;
}
/** Every phone, oldest first (the order they were added). */
export async function listPhones(db: D1Database): Promise<PhoneRow[]> {
  const { results } = await db.prepare(`SELECT ${PHONE_COLS} FROM phones ORDER BY created_at, id`).all<PhoneDbRow>();
  return results.map(phoneRow);
}
/** The phones attached to a Clicker, oldest first. */
export async function listClickerPhones(db: D1Database, clickerId: string): Promise<PhoneRow[]> {
  const { results } = await db.prepare(`SELECT ${PHONE_COLS} FROM phones WHERE clicker_id = ? ORDER BY created_at, id`)
    .bind(clickerId).all<PhoneDbRow>();
  return results.map(phoneRow);
}
/** Links (or, with null, unlinks) a phone's Clicker and sets its attach state. False when the phone is gone. */
export async function setPhoneClicker(db: D1Database, phoneId: string, clickerId: string | null, attachState: AttachState | null): Promise<boolean> {
  const r = await db.prepare("UPDATE phones SET clicker_id = ?, attach_state = ? WHERE id = ?").bind(clickerId, attachState, phoneId).run();
  return r.meta.changes > 0;
}
/** pending → attached; false when the phone wasn't pending. */
export async function markAttached(db: D1Database, phoneId: string): Promise<boolean> {
  const r = await db.prepare("UPDATE phones SET attach_state = 'attached' WHERE id = ? AND attach_state = 'pending'").bind(phoneId).run();
  return r.meta.changes > 0;
}
export async function renamePhoneRow(db: D1Database, phoneId: string, name: string): Promise<boolean> {
  const r = await db.prepare("UPDATE phones SET name = ? WHERE id = ?").bind(name, phoneId).run();
  return r.meta.changes > 0;
}
/** Corrects one phone's platform (from its hello); false when unchanged or unknown. */
export async function setPhonePlatform(db: D1Database, phoneId: string, platform: Platform): Promise<boolean> {
  const r = await db.prepare("UPDATE phones SET platform = ? WHERE id = ? AND platform != ?").bind(platform, phoneId, platform).run();
  return r.meta.changes > 0;
}
/** Stores the phone's setup progress; with lastSeen null (a report from the computer) last_seen is left as it was. */
export async function setPhoneSetup(db: D1Database, phoneId: string, setup: SetupProgress, lastSeen: number | null): Promise<void> {
  await db.prepare("UPDATE phones SET setup_json = ?, last_seen = COALESCE(?, last_seen) WHERE id = ?")
    .bind(JSON.stringify(setup), lastSeen, phoneId).run();
}
/** Whether ENTER follows this phone's unlock code (null: no code). The code itself is never stored. */
export async function setPhoneUnlockEnter(db: D1Database, phoneId: string, enter: boolean | null): Promise<void> {
  await db.prepare("UPDATE phones SET unlock_enter = ? WHERE id = ?").bind(enter === null ? null : enter ? 1 : 0, phoneId).run();
}
/** Stores (or with null, forgets) the iPhone's learned Start Broadcast point. */
export async function setPhoneSharePoint(db: D1Database, phoneId: string, p: { x: number; y: number } | null): Promise<void> {
  await db.prepare("UPDATE phones SET share_x = ?, share_y = ? WHERE id = ?").bind(p?.x ?? null, p?.y ?? null, phoneId).run();
}
/** Whether the hub may switch this iPhone's AssistiveTouch on and off itself (hands). */
export async function setPhoneHandsAuto(db: D1Database, phoneId: string, auto: boolean): Promise<boolean> {
  const r = await db.prepare("UPDATE phones SET hands_auto = ? WHERE id = ?").bind(auto ? 1 : 0, phoneId).run();
  return r.meta.changes > 0;
}
export async function setPhoneLastSeen(db: D1Database, phoneId: string, at: number): Promise<void> {
  await db.prepare("UPDATE phones SET last_seen = ? WHERE id = ?").bind(at, phoneId).run();
}
/** Deletes the phone (and its legacy rig_phones row, so a rollback can't bring its token back). */
export async function deletePhoneRow(db: D1Database, phoneId: string): Promise<boolean> {
  const [r] = await db.batch([
    db.prepare("DELETE FROM phones WHERE id = ?").bind(phoneId),
    db.prepare("DELETE FROM rig_phones WHERE id = ?").bind(phoneId),
  ]);
  return (r?.meta.changes ?? 0) > 0;
}
/** The newest run per phone (for PhoneSummary.lastActivity), with the routine's name for recipe runs. */
export async function lastRunsByPhone(db: D1Database, phoneIds: string[]): Promise<Map<string, { run: Run; recipeName: string | null }>> {
  const out = new Map<string, { run: Run; recipeName: string | null }>();
  if (!phoneIds.length) return out;
  const marks = phoneIds.map(() => "?").join(", ");
  const { results } = await db.prepare(`SELECT r.*, c.name AS recipe_name FROM runs r LEFT JOIN recipes c ON c.id = r.recipe_id
    WHERE r.phone_id IN (${marks}) AND r.started_at = (SELECT MAX(started_at) FROM runs x WHERE x.phone_id = r.phone_id)
    ORDER BY r.started_at DESC, r.id DESC`).bind(...phoneIds).all<RunRow & { recipe_name: string | null }>();
  for (const r of results) if (r.phone_id && !out.has(r.phone_id)) out.set(r.phone_id, { run: run(r), recipeName: r.recipe_name });
  return out;
}

// Runs
export async function insertRun(db: D1Database, r: Run): Promise<void> {
  await db.prepare(`INSERT INTO runs (id, rig_id, kind, status, prompt, recipe_id, recipe_version, summary, started_at, ended_at, phone_id, phone_name)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(r.id, r.rigId, r.kind, r.status, r.prompt, r.recipeId, r.recipeVersion, r.summary, r.startedAt, r.endedAt, r.phoneId ?? null,
      r.phoneName ?? null).run();
}
export async function getRun(db: D1Database, id: string): Promise<Run | null> {
  const r = await db.prepare("SELECT * FROM runs WHERE id = ?").bind(id).first<RunRow>();
  return r ? run(r) : null;
}
/** Newest first; filtered by phone (phones-first) or by Clicker (legacy rigId). */
export async function listRuns(db: D1Database, filter: { rigId?: string; phoneId?: string } = {}, limit = 50): Promise<Run[]> {
  const q = filter.phoneId
    ? db.prepare("SELECT * FROM runs WHERE phone_id = ? ORDER BY started_at DESC LIMIT ?").bind(filter.phoneId, limit)
    : filter.rigId
      ? db.prepare("SELECT * FROM runs WHERE rig_id = ? ORDER BY started_at DESC LIMIT ?").bind(filter.rigId, limit)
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

/** What GET /app/activity needs from a run's events, read in SQL instead of loading and parsing every event. */
export interface RunActivityEvents {
  /** action + recipe_step events. */
  steps: number;
  /** The latest action event. */
  lastAction: Extract<RunEvent, { type: "action" }> | null;
  /** The latest agent_text text or done summary that isn't blank, trimmed. */
  words: string | null;
}

/** Words rows per query; more pages are read only while every row on a page is blank. */
const WORDS_PAGE = 8;
// agent_text text / done summary, newest first. The SQL trim drops rows that are blank in ASCII whitespace; the caller's
// String.trim() (which also strips Unicode whitespace) decides the rest, so the result matches trimming every event.
const WORDS_SQL = `SELECT words FROM (SELECT seq, CASE json_extract(json, '$.type') WHEN 'agent_text' THEN json_extract(json, '$.text')
  WHEN 'done' THEN json_extract(json, '$.summary') END AS words FROM run_events WHERE run_id = ?)
  WHERE trim(words, char(32, 9, 10, 11, 12, 13)) <> '' ORDER BY seq DESC LIMIT ? OFFSET ?`;

export async function runActivityEvents(db: D1Database, runId: string): Promise<RunActivityEvents> {
  const [count, action, words] = await db.batch([
    db.prepare("SELECT COUNT(*) AS n FROM run_events WHERE run_id = ? AND json_extract(json, '$.type') IN ('action', 'recipe_step')")
      .bind(runId),
    db.prepare("SELECT json FROM run_events WHERE run_id = ? AND json_extract(json, '$.type') = 'action' ORDER BY seq DESC LIMIT 1")
      .bind(runId),
    db.prepare(WORDS_SQL).bind(runId, WORDS_PAGE, 0),
  ]);
  const steps = (count!.results[0] as { n: number }).n;
  const actionRow = action!.results[0] as { json: string } | undefined;
  const lastAction = actionRow ? (RunEvent.parse(JSON.parse(actionRow.json)) as Extract<RunEvent, { type: "action" }>) : null;
  let page = words!.results as { words: string }[];
  for (let offset = WORDS_PAGE; ; offset += WORDS_PAGE) {
    for (const r of page) if (r.words.trim()) return { steps, lastAction, words: r.words.trim() };
    if (page.length < WORDS_PAGE) return { steps, lastAction, words: null };
    page = (await db.prepare(WORDS_SQL).bind(runId, WORDS_PAGE, offset).all<{ words: string }>()).results;
  }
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

/** What a run is doing, for the Clicker's screen: the task text, or the routine's name for a recipe run. */
export async function runTaskText(db: D1Database, runId: string): Promise<string | null> {
  const r = await db.prepare("SELECT r.prompt, c.name FROM runs r LEFT JOIN recipes c ON c.id = r.recipe_id WHERE r.id = ?")
    .bind(runId).first<{ prompt: string | null; name: string | null }>();
  return r ? (r.prompt ?? r.name ?? null) : null;
}
