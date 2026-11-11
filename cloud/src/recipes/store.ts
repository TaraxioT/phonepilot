// Lane R. D1 access for recipes, recipe_versions and schedules (migrations/0002_recipes.sql).
import {
  type Platform, Recipe, RecipeDraft, type RecipeDetail, type RecipeSchedule, type RecipeSummary, type RecipeVersion,
  type RecipeVersionStatus,
} from "@esp-auto/contracts";
import { ulid } from "ulid";

interface RecipeRow { id: string; name: string; platform: Platform; active_version: number | null; webhook_token_hash: string | null; created_at: number }
interface VersionRow { recipe_id: string; version: number; body_json: string; status: RecipeVersionStatus; created_by: "user" | "agent"; created_at: number }
interface ScheduleRow { recipe_id: string; rig_id: string; cron: string; params_json: string; next_run_at: number }

export const newRecipeId = (): string => ulid();

/** Recipe bodies are stored as RecipeDraft JSON; id and version come from the row. */
const toRecipe = (v: VersionRow): Recipe => Recipe.parse({ ...RecipeDraft.parse(JSON.parse(v.body_json)), id: v.recipe_id, version: v.version });
const toVersion = (v: VersionRow): RecipeVersion => ({ recipeId: v.recipe_id, version: v.version, status: v.status, createdBy: v.created_by,
  createdAt: v.created_at, recipe: toRecipe(v) });
const toSchedule = (s: ScheduleRow): RecipeSchedule => ({ cron: s.cron, rigId: s.rig_id, params: JSON.parse(s.params_json) as Record<string, string> });

export async function getRecipeRow(db: D1Database, id: string): Promise<RecipeRow | null> {
  return db.prepare("SELECT * FROM recipes WHERE id = ?").bind(id).first<RecipeRow>();
}

/** Creates a recipe with version 1. Users' first versions are active; agents' are drafts. */
export async function createRecipe(db: D1Database, draft: RecipeDraft, createdBy: "user" | "agent", now = Date.now()): Promise<{ recipeId: string; version: number }> {
  const id = newRecipeId();
  const active = createdBy === "user";
  await db.batch([
    db.prepare("INSERT INTO recipes (id, name, platform, active_version, webhook_token_hash, created_at) VALUES (?, ?, ?, ?, NULL, ?)")
      .bind(id, draft.name, draft.platform, active ? 1 : null, now),
    db.prepare("INSERT INTO recipe_versions (recipe_id, version, body_json, status, created_by, created_at) VALUES (?, 1, ?, ?, ?, ?)")
      .bind(id, JSON.stringify(draft), active ? "active" : "draft", createdBy, now),
  ]);
  return { recipeId: id, version: 1 };
}

/** Adds version N+1 as a draft. Returns null when the recipe doesn't exist. */
export async function addDraftVersion(db: D1Database, recipeId: string, draft: RecipeDraft, createdBy: "user" | "agent", now = Date.now()): Promise<number | null> {
  // One statement, so two concurrent saves can't both take the same version number (the PK would reject one anyway).
  const row = await db.prepare(`INSERT INTO recipe_versions (recipe_id, version, body_json, status, created_by, created_at)
      SELECT ?, COALESCE(MAX(version), 0) + 1, ?, 'draft', ?, ? FROM recipe_versions WHERE recipe_id = ?
        AND EXISTS (SELECT 1 FROM recipes WHERE id = ?)
      HAVING COUNT(*) > 0
      RETURNING version`)
    .bind(recipeId, JSON.stringify(draft), createdBy, now, recipeId, recipeId).first<{ version: number }>();
  return row?.version ?? null;
}

export async function getRecipe(db: D1Database, recipeId: string, version: number): Promise<Recipe | null> {
  const v = await db.prepare("SELECT * FROM recipe_versions WHERE recipe_id = ? AND version = ?").bind(recipeId, version).first<VersionRow>();
  return v ? toRecipe(v) : null;
}

/** Makes `version` active and retires the previous active version. False when the version doesn't exist. */
export async function promoteVersion(db: D1Database, recipeId: string, version: number): Promise<boolean> {
  const v = await db.prepare("SELECT * FROM recipe_versions WHERE recipe_id = ? AND version = ?").bind(recipeId, version).first<VersionRow>();
  if (!v) return false;
  const name = RecipeDraft.parse(JSON.parse(v.body_json)).name;
  await db.batch([
    db.prepare("UPDATE recipe_versions SET status = 'retired' WHERE recipe_id = ? AND status = 'active' AND version != ?").bind(recipeId, version),
    db.prepare("UPDATE recipe_versions SET status = 'active' WHERE recipe_id = ? AND version = ?").bind(recipeId, version),
    db.prepare("UPDATE recipes SET active_version = ?, name = ? WHERE id = ?").bind(version, name, recipeId),
  ]);
  return true;
}

async function summaries(db: D1Database, where: string, binds: unknown[]): Promise<RecipeSummary[]> {
  const { results } = await db.prepare(`SELECT r.id, r.name, r.platform, r.active_version,
      (SELECT MAX(version) FROM recipe_versions v WHERE v.recipe_id = r.id) AS latest_version,
      s.rig_id, s.cron, s.params_json
    FROM recipes r LEFT JOIN schedules s ON s.recipe_id = r.id ${where} ORDER BY r.created_at DESC`)
    .bind(...binds).all<RecipeRow & { latest_version: number; rig_id: string | null; cron: string | null; params_json: string | null }>();
  return results.map((r) => ({ id: r.id, name: r.name, platform: r.platform, activeVersion: r.active_version, latestVersion: r.latest_version,
    schedule: r.cron && r.rig_id ? { cron: r.cron, rigId: r.rig_id, params: JSON.parse(r.params_json ?? "{}") as Record<string, string> } : null }));
}

export const listRecipeSummaries = (db: D1Database): Promise<RecipeSummary[]> => summaries(db, "", []);

export async function getRecipeSummary(db: D1Database, id: string): Promise<RecipeSummary | null> {
  return (await summaries(db, "WHERE r.id = ?", [id]))[0] ?? null;
}

export async function getRecipeDetail(db: D1Database, id: string): Promise<RecipeDetail | null> {
  const recipe = await getRecipeSummary(db, id);
  if (!recipe) return null;
  const { results } = await db.prepare("SELECT * FROM recipe_versions WHERE recipe_id = ? ORDER BY version DESC").bind(id).all<VersionRow>();
  return { recipe, versions: results.map(toVersion) };
}

// Webhook token
export async function setWebhookTokenHash(db: D1Database, recipeId: string, hash: string): Promise<void> {
  await db.prepare("UPDATE recipes SET webhook_token_hash = ? WHERE id = ?").bind(hash, recipeId).run();
}

// Schedules
export async function getSchedule(db: D1Database, recipeId: string): Promise<(RecipeSchedule & { nextRunAt: number }) | null> {
  const s = await db.prepare("SELECT * FROM schedules WHERE recipe_id = ?").bind(recipeId).first<ScheduleRow>();
  return s ? { ...toSchedule(s), nextRunAt: s.next_run_at } : null;
}

export async function upsertSchedule(db: D1Database, recipeId: string, s: RecipeSchedule, nextRunAt: number): Promise<void> {
  await db.prepare(`INSERT INTO schedules (recipe_id, rig_id, cron, params_json, next_run_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (recipe_id) DO UPDATE SET rig_id = excluded.rig_id, cron = excluded.cron, params_json = excluded.params_json, next_run_at = excluded.next_run_at`)
    .bind(recipeId, s.rigId, s.cron, JSON.stringify(s.params), nextRunAt).run();
}

export async function deleteSchedule(db: D1Database, recipeId: string): Promise<void> {
  await db.prepare("DELETE FROM schedules WHERE recipe_id = ?").bind(recipeId).run();
}

export async function dueSchedules(db: D1Database, now: number): Promise<(RecipeSchedule & { recipeId: string; nextRunAt: number })[]> {
  const { results } = await db.prepare("SELECT * FROM schedules WHERE next_run_at <= ? ORDER BY next_run_at").bind(now).all<ScheduleRow>();
  return results.map((s) => ({ ...toSchedule(s), recipeId: s.recipe_id, nextRunAt: s.next_run_at }));
}

/** Moves next_run_at forward only if nobody else already did (compare-and-set). True when this caller claimed the slot. */
export async function claimScheduleSlot(db: D1Database, recipeId: string, expected: number, next: number): Promise<boolean> {
  const res = await db.prepare("UPDATE schedules SET next_run_at = ? WHERE recipe_id = ? AND next_run_at = ?").bind(next, recipeId, expected).run();
  return res.meta.changes > 0;
}
