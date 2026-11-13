// Integration task X3, steps 2 and 3, against the DEPLOYED Worker (E2E=1 and E2E_ORIGIN; secrets as in e2eHarness.ts).
//   E2E_ORIGIN=https://esp-auto.mathew.workers.dev pnpm --filter @esp-auto/agent test:x3
// 2. A recipe replay through RecipeRunWorkflow (started by its webhook) finishes on the sims with no agent run and no
//    container instance, so no LLM calls.
// 3. A recipe whose checkpoint text the sim frames don't have ("About This iPhone"; the frames say "About") fails at
//    `expect`, starts a repair run in the agent container, and the agent saves draft v2. Real API calls, costs cents.
// The recipes are saved through /internal/recipes (the agent's save_recipe path); v1 is promoted and the webhook token set
// directly in D1, standing in for the Access-protected UI calls.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { RecipeDraft, SaveRecipeResponse, StoredRunEvent } from "@esp-auto/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cloudDir, deployedOrigin, enabled, type Harness, internalJson, sha256, sqlStr, startHarness, token, waitFor } from "./e2eHarness.js";

const exec = promisify(execFile);
const AGENT_CONTAINER_APP = process.env.E2E_AGENT_CONTAINER_APP ?? "esp-auto-agentcontainer";
const TERMINAL = ["succeeded", "failed", "cancelled"];

// tap_text reads one frame, so a checkpoint waits for the screen first (the sim cycles its frames on every request).
const steps = (expectText: string): RecipeDraft["steps"] => [
  { op: "open_app", name: "Settings" },
  { op: "expect", text: "General", timeoutMs: 8000, absent: false },
  { op: "tap_text", text: "General", occurrence: 1, approve: false },
  { op: "expect", text: expectText, timeoutMs: 8000, absent: false },
];
const good: RecipeDraft = { name: "X3 open About", platform: "ios", params: {}, steps: steps("About") };
const stale: RecipeDraft = { name: "X3 open About (stale label)", platform: "ios", params: {}, steps: steps("About This iPhone") };

interface RunRow { id: string; kind: string; status: string; summary: string | null; recipe_id: string | null; recipe_version: number | null }

let h: Harness | undefined;
const recipes: Record<"good" | "stale", { id: string; hookToken: string }> = { good: { id: "", hookToken: "" }, stale: { id: "", hookToken: "" } };

/** Agent container instances for this rig (AgentContainer is addressed by rigId, and an instance is named after it). */
async function containerInstances(): Promise<{ name: string; state: string; location: string }[]> {
  const { stdout: list } = await exec("pnpm", ["exec", "wrangler", "containers", "list", "--json"], { cwd: cloudDir });
  const app = (JSON.parse(list) as { id: string; name: string }[]).find((a) => a.name === AGENT_CONTAINER_APP);
  if (!app) throw new Error(`no container application ${AGENT_CONTAINER_APP}`);
  const { stdout } = await exec("pnpm", ["exec", "wrangler", "containers", "instances", app.id, "--json"], { cwd: cloudDir });
  return (JSON.parse(stdout) as { name: string; state: string; location: string }[]).filter((i) => i.name === h!.rigId);
}

async function saveAndPromote(draft: RecipeDraft): Promise<{ id: string; hookToken: string }> {
  const { recipeId } = await internalJson<SaveRecipeResponse>(h!.origin, h!.internalToken, "POST", "/internal/recipes", { runId: "x3_setup", draft });
  const hookToken = token();
  await h!.exec(`UPDATE recipe_versions SET status = 'active' WHERE recipe_id = ${sqlStr(recipeId)} AND version = 1;
    UPDATE recipes SET active_version = 1, webhook_token_hash = ${sqlStr(sha256(hookToken))} WHERE id = ${sqlStr(recipeId)};`);
  return { id: recipeId, hookToken };
}

async function triggerHook(r: { id: string; hookToken: string }): Promise<string> {
  const res = await fetch(`${h!.origin}/hooks/recipes/${r.id}/run`, { method: "POST",
    headers: { authorization: `Bearer ${r.hookToken}`, "content-type": "application/json" }, body: JSON.stringify({ rigId: h!.rigId, params: {} }) });
  const body = await res.text();
  expect(res.status, body).toBe(202);
  return (JSON.parse(body) as { runId: string }).runId;
}

async function run(id: string): Promise<RunRow> {
  return (await h!.query<RunRow>(`SELECT id, kind, status, summary, recipe_id, recipe_version FROM runs WHERE id = ${sqlStr(id)}`))[0]!;
}

async function waitTerminal(id: string, timeoutMs: number): Promise<RunRow> {
  let row: RunRow | undefined;
  await waitFor(async () => TERMINAL.includes((row = await run(id))?.status ?? ""), timeoutMs, `run ${id} to finish`, 2000);
  return row!;
}

async function events(id: string): Promise<StoredRunEvent["event"][]> {
  const rows = await h!.query<{ json: string }>(`SELECT json FROM run_events WHERE run_id = ${sqlStr(id)} ORDER BY seq`);
  return rows.map((r) => {
    const parsed = JSON.parse(r.json) as StoredRunEvent | StoredRunEvent["event"];
    return "event" in parsed ? parsed.event : parsed;
  });
}

describe.skipIf(!enabled || !deployedOrigin)("X3: recipe replay and repair against the deployed Worker", () => {
  beforeAll(async () => {
    h = await startHarness({ label: "x3" });
    recipes.good = await saveAndPromote(good);
    recipes.stale = await saveAndPromote(stale);
  }, 180_000);

  afterAll(async () => {
    const ids = [recipes.good.id, recipes.stale.id].filter(Boolean).map(sqlStr).join(", ");
    if (h && ids) {
      await h.exec(`DELETE FROM recipe_versions WHERE recipe_id IN (${ids}); DELETE FROM schedules WHERE recipe_id IN (${ids});
        DELETE FROM recipes WHERE id IN (${ids});`).catch((e) => console.error("recipe cleanup failed", e));
    }
    await h?.close();
  }, 120_000);

  it("step 2: replays through RecipeRunWorkflow with no agent run and no container", async () => {
    const before = await containerInstances();
    const t0 = Date.now();
    const runId = await triggerHook(recipes.good);
    const row = await waitTerminal(runId, 120_000);
    const evs = await events(runId);
    const after = await containerInstances();
    const others = await h!.query<RunRow>(`SELECT id, kind, status FROM runs WHERE rig_id = ${sqlStr(h!.rigId)} AND id != ${sqlStr(runId)}
      AND started_at >= ${t0}`);
    console.log(JSON.stringify({ step: 2, run: row, ms: Date.now() - t0, events: evs.map((e) => e.type === "recipe_step" ? `step ${e.index} ${e.ok}` : e.type),
      commands: h!.bridge.executed.map((e) => e.cmd.op), containerInstancesBefore: before.length, containerInstancesAfter: after.length, otherRuns: others }, null, 1));

    expect(row).toMatchObject({ kind: "recipe", status: "succeeded", recipe_id: recipes.good.id, recipe_version: 1 });
    expect(evs.filter((e) => e.type === "recipe_step" && e.ok)).toHaveLength(4);
    expect(evs.some((e) => e.type === "agent_text")).toBe(false);
    expect(others).toEqual([]); // no agent or repair run
    expect(before).toEqual([]);
    expect(after).toEqual([]); // the agent container was never started
  }, 180_000);

  it("step 3: a checkpoint the frames don't have fails at expect, starts a repair run, and the agent saves draft v2", async () => {
    const t0 = Date.now();
    const runId = await triggerHook(recipes.stale);
    const row = await waitTerminal(runId, 120_000);
    expect(row).toMatchObject({ kind: "recipe", status: "failed" });
    expect(row.summary).toContain("expect_timeout");

    let repair: RunRow | undefined;
    await waitFor(async () => (repair = (await h!.query<RunRow>(`SELECT id, kind, status, summary, recipe_id, recipe_version FROM runs
      WHERE rig_id = ${sqlStr(h!.rigId)} AND kind = 'repair' AND recipe_id = ${sqlStr(recipes.stale.id)}`))[0]) !== undefined,
    60_000, "the repair run", 2000);
    const repaired = await waitTerminal(repair!.id, 420_000);
    const versions = await h!.query<{ version: number; status: string; created_by: string; body_json: string }>(
      `SELECT version, status, created_by, body_json FROM recipe_versions WHERE recipe_id = ${sqlStr(recipes.stale.id)} ORDER BY version`);
    const repairEvents = await events(repair!.id);
    const placement = (await containerInstances()).map((i) => ({ location: i.location, state: i.state }));
    console.log(JSON.stringify({ step: 3, failedRun: row, repairRun: repaired, ms: Date.now() - t0, containerPlacement: placement,
      repairEvents: repairEvents.map((e) => e.type === "agent_text" ? `text: ${e.text.slice(0, 160)}` : e.type === "action" ? `action ${e.action.op} ${e.ok}` : e.type),
      versions: versions.map((v) => ({ version: v.version, status: v.status, created_by: v.created_by, steps: (JSON.parse(v.body_json) as RecipeDraft).steps })) }, null, 1));

    expect(repaired.recipe_version).toBe(1);
    expect(repairEvents.some((e) => e.type === "agent_text")).toBe(true); // the agent ran (in the container)
    const v2 = versions.find((v) => v.version === 2);
    expect(v2).toMatchObject({ status: "draft", created_by: "agent" });
    const v2Steps = (JSON.parse(v2!.body_json) as RecipeDraft).steps;
    expect(v2Steps.some((s) => s.op === "expect" && s.text === "About This iPhone")).toBe(false);
    expect(versions.find((v) => v.version === 1)?.status).toBe("active"); // the draft does not replace v1
  }, 600_000);
});
