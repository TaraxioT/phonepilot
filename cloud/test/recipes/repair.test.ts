import { env } from "cloudflare:workers";
import { introspectWorkflow } from "cloudflare:test";
import { hubErrorCode, type Recipe, Recipe as RecipeSchema, RecipeDetail, type RecipeDraft, SaveRecipeResponse } from "@phonepilot/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getRun } from "../../src/db.js";
import { hubFor } from "../../src/hub/client.js";
import { buildRepairPrompt, isSecretParam } from "../../src/recipes/repairPrompt.js";
import { recipeRunDeps, startRepairRun } from "../../src/recipes/runs.js";
import { runDueSchedules } from "../../src/recipes/scheduler.js";
import { getRecipe } from "../../src/recipes/store.js";
import { api, createRig, internal } from "../routes/helpers.js";

const sms: Recipe = RecipeSchema.parse({
  id: "rcp_01", name: "SMS myself", platform: "android", version: 3,
  params: { text: { description: "Message body" }, pin: { description: "Unlock PIN" }, api_token: {} },
  steps: [
    { op: "open_app", name: "Messages" },
    { op: "type", text: "{{pin}}" },
    { op: "expect", text: "Start chat" },
    { op: "type", text: "{{text}}" },
    { op: "tap_text", text: "Send", approve: true },
  ],
});
const values = { text: "hello there", pin: "4921", api_token: "tok_live_abc" };

describe("buildRepairPrompt", () => {
  const prompt = buildRepairPrompt(sms, 2, "expect_timeout", values);

  it("repair prompt includes failed step index and error", () => {
    expect(prompt).toContain("index 2");
    expect(prompt).toContain("expect_timeout");
    expect(prompt).toContain(JSON.stringify(sms.steps[2]));
  });

  it("contains the recipe JSON and the repair instruction", () => {
    expect(prompt).toContain(JSON.stringify(sms, null, 2));
    expect(prompt).toContain("finish the original goal from the current screen, then call save_recipe with a corrected full recipe");
  });

  it("lists param values with secret ones replaced by ***", () => {
    expect(prompt).toContain('text = "hello there"');
    expect(prompt).toContain("pin = ***");
    expect(prompt).toContain("api_token = ***");
    expect(prompt).not.toContain("4921");
    expect(prompt).not.toContain("tok_live_abc");
  });

  it("secret params: by name part or by description", () => {
    for (const n of ["pin", "password", "otp_code", "api_token", "card_cvv", "secret", "login_passcode"]) expect(isSecretParam(n, {}), n).toBe(true);
    for (const n of ["text", "pinned_chat", "tokens_left", "contact", "zip_code"]) expect(isSecretParam(n, {}), n).toBe(false);
    expect(isSecretParam("word", { description: "Bank password" })).toBe(true);
    expect(isSecretParam("word", { description: "Kept secret" })).toBe(true);
  });

  it("secret: true marks any param secret, whatever its name", () => {
    expect(isSecretParam("word", { secret: true })).toBe(true);
    expect(isSecretParam("word", { secret: false })).toBe(false);
    const r = RecipeSchema.parse({ ...sms, params: { text: {}, member_code: { secret: true } } });
    const p = buildRepairPrompt(r, 0, "text_not_found", { text: "code 77815", member_code: "77815" });
    expect(p).toContain("member_code = ***");
    expect(p).not.toContain("77815");
  });

  it("a secret value is masked even where it appears inside another param's value", () => {
    const p = buildRepairPrompt(sms, 0, "text_not_found", { text: "my pin is 4921", pin: "4921", api_token: "x" });
    expect(p).not.toContain("4921");
  });
});

describe("repair handoff", () => {
  const startAgentRun = vi.fn<typeof recipeRunDeps.startAgentRun>();
  const real = recipeRunDeps.startAgentRun;
  let wf: Awaited<ReturnType<typeof introspectWorkflow>>;
  beforeEach(async () => {
    recipeRunDeps.startAgentRun = startAgentRun;
    startAgentRun.mockReset().mockResolvedValue(undefined);
    wf = await introspectWorkflow(env.RECIPE_RUN);
  });
  afterEach(async () => {
    recipeRunDeps.startAgentRun = real;
    await wf.dispose();
  });

  async function savedRecipe(draft: RecipeDraft): Promise<Recipe> {
    const res = await api("/api/recipes", { method: "POST", body: JSON.stringify(draft) });
    const { recipeId, version } = SaveRecipeResponse.parse(await res.json());
    return (await getRecipe(env.DB, recipeId, version))!;
  }
  const draft = (name = "Go home"): RecipeDraft => ({ name, platform: "ios", params: {}, steps: [{ op: "expect", text: "Home", timeoutMs: 8000, absent: false }] });

  it("starts a queued repair run that claims the rig and tells the agent which recipe to fix", async () => {
    const rig = await createRig("ios");
    const recipe = await savedRecipe(draft());
    const runId = await startRepairRun(env, rig.rigId, { recipe, failedIndex: 0, error: "expect_timeout", detail: "", params: {} });
    expect(runId).toBeTruthy();
    expect(startAgentRun).toHaveBeenCalledOnce();
    const input = startAgentRun.mock.calls[0]![1];
    expect(input).toMatchObject({ runId, rigId: rig.rigId, kind: "repair", platform: "ios",
      repair: { recipeId: recipe.id, version: 1, failedIndex: 0, error: "expect_timeout" } });
    expect(input.prompt).toContain("save_recipe");
    expect(await getRun(env.DB, runId!)).toMatchObject({ kind: "repair", status: "queued", recipeId: recipe.id, recipeVersion: 1 });
    expect((await hubFor(env, rig.rigId).status()).activeRunId).toBe(runId);
  });

  it("repair run that calls save_recipe produces draft version N+1 linked by recipe_id", async () => {
    const rig = await createRig("ios");
    const recipe = await savedRecipe(draft());
    await api(`/api/recipes/${recipe.id}`, { method: "PUT", body: JSON.stringify(draft("Go home v2")) }); // v2 draft by the user
    const runId = await startRepairRun(env, rig.rigId, { recipe, failedIndex: 0, error: "text_not_found", detail: "", params: {} });
    const { repair } = startAgentRun.mock.calls[0]![1];

    // What the agent's save_recipe tool sends for a repair run (lane A passes repair.recipeId).
    const res = await internal("/internal/recipes", { method: "POST",
      body: JSON.stringify({ runId, recipeId: repair!.recipeId, draft: draft("Go home (repaired)") }) });
    expect(SaveRecipeResponse.parse(await res.json())).toEqual({ recipeId: recipe.id, version: 3 });
    const d = RecipeDetail.parse(await (await api(`/api/recipes/${recipe.id}`)).json());
    expect(d.recipe.activeVersion).toBe(1);
    expect(d.versions[0]).toMatchObject({ version: 3, status: "draft", createdBy: "agent", recipe: { name: "Go home (repaired)" } });
  });

  it("agent start failure marks the repair run failed, frees the rig and rethrows the reason", async () => {
    const rig = await createRig("ios");
    const recipe = await savedRecipe(draft());
    startAgentRun.mockRejectedValueOnce(new Error("runner_offline: no local agent runner is connected; start it on your Mac"));
    const err = await startRepairRun(env, rig.rigId, { recipe, failedIndex: 0, error: "expect_timeout", detail: "", params: {} })
      .catch((e: unknown) => e);
    expect(hubErrorCode(err)).toBe("runner_offline");
    const { results } = await env.DB.prepare("SELECT status, summary FROM runs WHERE kind = 'repair' AND rig_id = ?").bind(rig.rigId).all();
    expect(results[0]).toMatchObject({ status: "failed" });
    expect(String(results[0]!.summary)).toContain("no local agent runner is connected");
    expect((await hubFor(env, rig.rigId).status()).activeRunId).toBeNull();
  });

  it("busy rig → no repair run", async () => {
    const rig = await createRig("ios");
    const recipe = await savedRecipe(draft());
    await hubFor(env, rig.rigId).claimRun("someone_else");
    expect(await startRepairRun(env, rig.rigId, { recipe, failedIndex: 0, error: "expect_timeout", detail: "", params: {} })).toBeNull();
    expect(startAgentRun).not.toHaveBeenCalled();
  });

  it("draft is not used by schedules until promoted", async () => {
    const rig = await createRig("ios");
    const recipe = await savedRecipe(draft());
    await api(`/api/recipes/${recipe.id}/schedule`, { method: "PUT", body: JSON.stringify({ cron: "* * * * *", rigId: rig.rigId, params: {} }) });
    await internal("/internal/recipes", { method: "POST", body: JSON.stringify({ runId: "r", recipeId: recipe.id, draft: draft("v2 draft") }) });

    const due = async (t: number) => {
      await env.DB.prepare("UPDATE schedules SET next_run_at = ? WHERE recipe_id = ?").bind(t - 1000, recipe.id).run();
      await runDueSchedules(env, t);
      const row = await env.DB.prepare("SELECT id, recipe_version FROM runs WHERE recipe_id = ? AND kind = 'recipe' ORDER BY rowid DESC LIMIT 1")
        .bind(recipe.id).first<{ id: string; recipe_version: number }>();
      await hubFor(env, rig.rigId).releaseRun(row!.id); // let the next slot start without waiting for the workflow
      return row!.recipe_version;
    };
    expect(await due(Date.parse("2026-11-12T10:00:30Z"))).toBe(1);
    await api(`/api/recipes/${recipe.id}/versions/2/promote`, { method: "POST" });
    expect(await due(Date.parse("2026-11-12T10:01:30Z"))).toBe(2);
  });
});
