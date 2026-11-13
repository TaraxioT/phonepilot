// Lane R. Starting recipe runs (manual, schedule, webhook) and repair runs, and the real deps for RecipeRunWorkflow.
import { type ActionError, HubError, type Recipe } from "@esp-auto/contracts";
import { renderParams } from "@esp-auto/core";
import { startAgentRun } from "../agent/startRun.js";
import { getRig, insertRun, newRunId, setRunStatus } from "../db.js";
import type { Env } from "../env.js";
import { hubFor } from "../hub/client.js";
import type { RecipeRunDeps, RecipeRunParams, RepairRequest } from "./RecipeRunWorkflow.js";
import { buildRepairPrompt } from "./repairPrompt.js";
import { hubRigPort } from "./rigPort.js";
import { getRecipe, getRecipeRow } from "./store.js";

/** Seam for tests (same pattern as lane C's runDeps in routes/api.ts). */
export const recipeRunDeps = { startAgentRun };

/** 409: the rig already has an active run, or the recipe has no active version. */
export class RecipeConflict extends Error {}

export type RunTrigger = "manual" | "schedule" | "webhook";

/** Every {{param}} in the recipe must be supplied. Returns the first problem, or null. */
export function paramsProblem(recipe: Recipe, params: Record<string, string>): string | null {
  for (const s of recipe.steps) {
    const texts = s.op === "type" || s.op === "tap_text" || s.op === "expect" ? [s.text] : s.op === "run_shortcut" || s.op === "open_app" ? [s.name] : [];
    for (const t of texts) {
      try {
        renderParams(t, params);
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    }
  }
  return null;
}

export async function startRecipeRun(env: Env, i: { rigId: string; recipeId: string; version?: number; params: Record<string, string>;
  trigger: RunTrigger }): Promise<{ runId: string }> {
  const rig = await getRig(env.DB, i.rigId);
  if (!rig) throw new HubError("not_found", `rig ${i.rigId}`);
  const row = await getRecipeRow(env.DB, i.recipeId);
  if (!row) throw new HubError("not_found", `recipe ${i.recipeId}`);
  const version = i.version ?? row.active_version;
  if (version === null) throw new RecipeConflict(`recipe ${i.recipeId} has no active version; promote one first`);
  const recipe = await getRecipe(env.DB, i.recipeId, version);
  if (!recipe) throw new HubError("not_found", `recipe ${i.recipeId} v${version}`);
  if (recipe.platform !== rig.platform) throw new HubError("bad_request", `recipe is for ${recipe.platform}, rig ${rig.id} is ${rig.platform}`);
  const problem = paramsProblem(recipe, i.params);
  if (problem) throw new HubError("bad_request", problem);

  const runId = newRunId();
  const hub = hubFor(env, rig.id);
  // The rig's DeviceHub owns "one run per rig" for agent and recipe runs alike (lane C ruling 7).
  if (!(await hub.claimRun(runId))) throw new RecipeConflict(`rig ${rig.id} already has an active run`);
  try {
    await insertRun(env.DB, { id: runId, rigId: rig.id, kind: "recipe", status: "queued", prompt: null,
      recipeId: recipe.id, recipeVersion: version, summary: null, startedAt: Date.now(), endedAt: null });
    const params: RecipeRunParams = { runId, rigId: rig.id, recipeId: recipe.id, version, params: i.params };
    await env.RECIPE_RUN.create({ id: runId, params });
  } catch (e) {
    await setRunStatus(env.DB, runId, "failed", `workflow start failed: ${e instanceof Error ? e.message : String(e)}`);
    await hub.releaseRun(runId);
    throw e;
  }
  console.log(`recipe run ${runId} started (${i.trigger}) recipe=${recipe.id} v${version} rig=${rig.id}`);
  return { runId };
}

/**
 * Creates a queued repair run and hands it to the local agent runner. Null when the rig is busy. When the runner could
 * not start it (offline, busy, no answer) the repair run is marked failed, the rig freed, and the error rethrown so the
 * recipe run can say why.
 */
export async function startRepairRun(env: Env, rigId: string, req: RepairRequest): Promise<string | null> {
  const { recipe, failedIndex, error, params } = req;
  const prompt = buildRepairPrompt(recipe, failedIndex, error, params);
  const runId = newRunId();
  const hub = hubFor(env, rigId);
  if (!(await hub.claimRun(runId))) return null;
  await insertRun(env.DB, { id: runId, rigId, kind: "repair", status: "queued", prompt,
    recipeId: recipe.id, recipeVersion: recipe.version, summary: null, startedAt: Date.now(), endedAt: null });
  try {
    await recipeRunDeps.startAgentRun(env, { runId, rigId, kind: "repair", prompt, platform: recipe.platform,
      repair: { recipeId: recipe.id, version: recipe.version, failedIndex, error: error satisfies ActionError } });
  } catch (e) {
    const summary = `agent start failed: ${e instanceof Error ? e.message : String(e)}`;
    await setRunStatus(env.DB, runId, "failed", summary);
    await hub.appendRunEvent(runId, { type: "done", outcome: "failed", summary }).catch(() => undefined);
    await hub.releaseRun(runId);
    throw e;
  }
  return runId;
}

/**
 * Approvals are off unless the Worker has REQUIRE_APPROVALS=1 (the user removed them from the UI; same switch as the
 * agent's approval hook). Read untyped because cloud/src/env.ts is frozen and the var is optional.
 */
export function approvalsRequired(env: { REQUIRE_APPROVALS?: string | undefined }): boolean {
  return env.REQUIRE_APPROVALS?.trim() === "1";
}

export function workflowDeps(env: Env, p: RecipeRunParams): RecipeRunDeps {
  const port = hubRigPort(env, p.rigId, p.runId);
  return {
    ...port,
    requireApprovals: approvalsRequired(env as Env & { REQUIRE_APPROVALS?: string }),
    loadRecipe: async (recipeId, version) => {
      const r = await getRecipe(env.DB, recipeId, version);
      if (!r) throw new HubError("not_found", `recipe ${recipeId} v${version}`);
      return r;
    },
    setRunStatus: async (status, summary) => {
      await setRunStatus(env.DB, p.runId, status, summary);
    },
    startRepair: (req) => startRepairRun(env, p.rigId, req),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}
