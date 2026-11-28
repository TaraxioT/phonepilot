import { env, exports } from "cloudflare:workers";
import { introspectWorkflow } from "cloudflare:test";
import {
  type RecipeDraft, RecipeDetail, RecipeListResponse, RecipeSummary, SaveRecipeResponse, StartRunResponse, WebhookTokenResponse,
} from "@phonepilot/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listRunEvents } from "../../src/db.js";
import { hubFor } from "../../src/hub/client.js";
import { autoAck, openBridge } from "../hub/sockets.js";
import { handleScheduled } from "../../src/recipes/scheduler.js";
import { api, BASE, createRig, internal } from "../routes/helpers.js";

const draft = (over: Partial<RecipeDraft> = {}): RecipeDraft => ({
  name: "Go home", platform: "ios", params: {}, steps: [{ op: "system", action: "home" }], ...over,
});
const post = (body: unknown) => ({ method: "POST", body: JSON.stringify(body) });
const put = (body: unknown) => ({ method: "PUT", body: JSON.stringify(body) });

async function createRecipe(d: RecipeDraft = draft()): Promise<string> {
  const res = await api("/api/recipes", post(d));
  expect(res.status).toBe(201);
  return SaveRecipeResponse.parse(await res.json()).recipeId;
}
async function detail(id: string): Promise<RecipeDetail> {
  const res = await api(`/api/recipes/${id}`);
  expect(res.status).toBe(200);
  return RecipeDetail.parse(await res.json());
}

// Recipe runs start real workflow instances; the introspector lets each test dispose of them.
let wf: Awaited<ReturnType<typeof introspectWorkflow>>;
beforeEach(async () => { wf = await introspectWorkflow(env.RECIPE_RUN); });
afterEach(async () => { await wf.dispose(); });

describe("recipe storage", () => {
  it("POST /api/recipes creates version 1, active (user-authored)", async () => {
    const id = await createRecipe();
    const d = await detail(id);
    expect(d.recipe).toMatchObject({ id, name: "Go home", platform: "ios", activeVersion: 1, latestVersion: 1, schedule: null });
    expect(d.versions).toHaveLength(1);
    expect(d.versions[0]).toMatchObject({ version: 1, status: "active", createdBy: "user", recipe: { id, version: 1, name: "Go home" } });
  });

  it("PUT /api/recipes/:id stores a new user version as draft; promote makes it active", async () => {
    const id = await createRecipe();
    const res = await api(`/api/recipes/${id}`, put(draft({ name: "Go home v2" })));
    expect(res.status).toBe(200);
    expect(SaveRecipeResponse.parse(await res.json())).toEqual({ recipeId: id, version: 2 });

    let d = await detail(id);
    expect(d.recipe).toMatchObject({ activeVersion: 1, latestVersion: 2 });
    expect(d.versions.map((v) => [v.version, v.status, v.createdBy])).toEqual([[2, "draft", "user"], [1, "active", "user"]]);

    const p = await api(`/api/recipes/${id}/versions/2/promote`, { method: "POST" });
    expect(p.status).toBe(200);
    expect(RecipeSummary.parse(await p.json())).toMatchObject({ id, activeVersion: 2, name: "Go home v2" });
    d = await detail(id);
    expect(d.versions.map((v) => [v.version, v.status])).toEqual([[2, "active"], [1, "retired"]]);
  });

  it("promoting an unknown version → 404; unknown recipe → 404", async () => {
    const id = await createRecipe();
    expect((await api(`/api/recipes/${id}/versions/9/promote`, { method: "POST" })).status).toBe(404);
    expect((await api(`/api/recipes/nope`)).status).toBe(404);
    expect((await api(`/api/recipes/nope`, put(draft()))).status).toBe(404);
  });

  it("invalid recipe body → 400 with zod issues", async () => {
    const res = await api("/api/recipes", post({ name: "x", platform: "ios", steps: [{ op: "tap", x: 2, y: 0.5 }] }));
    expect(res.status).toBe(400);
    const body = await res.json<{ error: string; detail: string }>();
    expect(body.error).toBe("bad_request");
    expect(body.detail).toContain("steps.0.x");
  });

  it("a new version must keep the recipe's platform", async () => {
    const id = await createRecipe();
    expect((await api(`/api/recipes/${id}`, put(draft({ platform: "android" })))).status).toBe(400);
  });

  it("every hub error comes back as ApiError with a bare detail (no \"<code>: \" prefix), as on /api/*", async () => {
    const id = await createRecipe();
    const wrong = await api(`/api/recipes/${id}`, put(draft({ platform: "android" })));
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toEqual({ error: "bad_request", detail: "This routine is for an iPhone." });
    const gone = await api("/api/recipes/nope");
    expect(gone.status).toBe(404);
    expect(await gone.json()).toEqual({ error: "not_found", detail: "That routine isn't there any more." });
    const agentGone = await internal("/internal/recipes", post({ runId: "run_z", recipeId: "nope", draft: draft() }));
    expect(agentGone.status).toBe(404);
    expect(await agentGone.json()).toEqual({ error: "not_found", detail: "That routine isn't there any more." });
  });

  it("GET /api/recipes lists summaries", async () => {
    const id = await createRecipe(draft({ name: "Listed" }));
    const res = await api("/api/recipes");
    expect(res.status).toBe(200);
    const { recipes } = RecipeListResponse.parse(await res.json());
    const mine = recipes.find((r) => r.id === id);
    expect(mine).toMatchObject({ name: "Listed", activeVersion: 1, latestVersion: 1 });
  });

  it("POST /internal/recipes saves an agent draft (created_by 'agent', status 'draft', never active)", async () => {
    const res = await internal("/internal/recipes", post({ runId: "run_x", draft: draft({ name: "Agent made" }) }));
    expect(res.status).toBe(201);
    const { recipeId, version } = SaveRecipeResponse.parse(await res.json());
    expect(version).toBe(1);
    const d = await detail(recipeId);
    expect(d.recipe.activeVersion).toBeNull();
    expect(d.versions[0]).toMatchObject({ status: "draft", createdBy: "agent" });

    const res2 = await internal("/internal/recipes", post({ runId: "run_y", recipeId, draft: draft({ name: "Agent made v2" }) }));
    expect(SaveRecipeResponse.parse(await res2.json())).toEqual({ recipeId, version: 2 });
    expect((await detail(recipeId)).recipe.activeVersion).toBeNull();
  });

  it("auth: /api/recipes needs Access, /internal/recipes needs the internal token", async () => {
    expect((await exports.default.fetch(`${BASE}/api/recipes`)).status).toBe(401);
    const bad = await exports.default.fetch(`${BASE}/internal/recipes`, { method: "POST", headers: { Authorization: "Bearer nope" }, body: "{}" });
    expect(bad.status).toBe(401);
  });
});

describe("running recipes", () => {
  it("POST /api/recipes/:id/run starts a queued recipe run and a workflow instance", async () => {
    const rig = await createRig("ios");
    const id = await createRecipe();
    const res = await api(`/api/recipes/${id}/run`, post({ rigId: rig.rigId, params: {} }));
    expect(res.status).toBe(202);
    const { runId } = StartRunResponse.parse(await res.json());
    const row = await env.DB.prepare("SELECT * FROM runs WHERE id = ?").bind(runId).first<Record<string, unknown>>();
    expect(row).toMatchObject({ rig_id: rig.rigId, kind: "recipe", recipe_id: id, recipe_version: 1 });
    expect((await wf.get()).length).toBe(1);
    expect(await env.RECIPE_RUN.get(runId)).toBeDefined();
  });

  it("the real workflow runs with no bridge connected, fails the run and frees the rig", async () => {
    const rig = await createRig("ios");
    const id = await createRecipe();
    const res = await api(`/api/recipes/${id}/run`, post({ rigId: rig.rigId, params: {} }));
    const { runId } = StartRunResponse.parse(await res.json());
    const [instance] = await wf.get();
    await instance!.waitForStatus("complete");
    expect(await instance!.getOutput()).toMatchObject({ outcome: "failed" });
    const row = await env.DB.prepare("SELECT status, summary, ended_at FROM runs WHERE id = ?").bind(runId).first<Record<string, unknown>>();
    expect(row).toMatchObject({ status: "failed" });
    expect(row!.ended_at).not.toBeNull();
    // The rig is free again.
    expect((await api(`/api/recipes/${id}/run`, post({ rigId: rig.rigId, params: {} }))).status).toBe(202);
  });

  it("the real workflow drives the DeviceHub: commands reach the bridge and the run succeeds", async () => {
    const rig = await createRig("ios");
    const bridge = await openBridge(rig.rigId, rig.bridgeToken);
    autoAck(bridge);
    await bridge.next(() => false, 50).catch(() => undefined); // let the hello land
    const id = await createRecipe(draft({ steps: [{ op: "system", action: "home" }, { op: "key", key: "a", mods: [] }] }));
    const { runId } = StartRunResponse.parse(await (await api(`/api/recipes/${id}/run`, post({ rigId: rig.rigId, params: {} }))).json());
    const [instance] = await wf.get();
    await instance!.waitForStatus("complete");
    expect(await instance!.getOutput()).toMatchObject({ outcome: "succeeded" });

    const cmds = bridge.all<{ t: string; cmd: { op: string; key?: string } }>((m) => m.t === "cmd").map((m) => m.cmd);
    expect(cmds).toMatchObject([{ op: "key", key: "h" }, { op: "key", key: "a" }]);
    const run = await env.DB.prepare("SELECT status FROM runs WHERE id = ?").bind(runId).first<{ status: string }>();
    expect(run!.status).toBe("succeeded");
    const types = (await listRunEvents(env.DB, runId)).map((e) => e.event.type);
    expect(types).toEqual(["status", "command", "action", "recipe_step", "command", "action", "recipe_step", "done"]);
    expect((await hubFor(env, rig.rigId).status()).activeRunId).toBeNull();
    bridge.ws.close();
  });

  it("refuses to start when a run is already active on the rig (409)", async () => {
    const rig = await createRig("ios");
    const id = await createRecipe();
    expect(await hubFor(env, rig.rigId).claimRun("busy1")).toBe(true);
    const res = await api(`/api/recipes/${id}/run`, post({ rigId: rig.rigId, params: {} }));
    expect(res.status).toBe(409);
    expect((await wf.get()).length).toBe(0);
  });

  it("missing param → 400; wrong platform → 400; no active version → 409; unknown rig → 404", async () => {
    const rig = await createRig("ios");
    const withParam = await createRecipe(draft({ params: { who: { secret: false } }, steps: [{ op: "type", text: "hi {{who}}" }] }));
    expect((await api(`/api/recipes/${withParam}/run`, post({ rigId: rig.rigId, params: {} }))).status).toBe(400);

    const android = await createRecipe(draft({ platform: "android", steps: [{ op: "system", action: "back" }] }));
    expect((await api(`/api/recipes/${android}/run`, post({ rigId: rig.rigId }))).status).toBe(400);

    const agentRes = await internal("/internal/recipes", post({ runId: "r", draft: draft() }));
    const { recipeId: draftOnly } = SaveRecipeResponse.parse(await agentRes.json());
    expect((await api(`/api/recipes/${draftOnly}/run`, post({ rigId: rig.rigId }))).status).toBe(409);

    expect((await api(`/api/recipes/${withParam}/run`, post({ rigId: "nope", params: { who: "x" } }))).status).toBe(404);
    expect((await wf.get()).length).toBe(0);
  });

  it("webhook with wrong token → 401; right token starts a run", async () => {
    const rig = await createRig("ios");
    const id = await createRecipe();
    const tokRes = await api(`/api/recipes/${id}/webhook-token`, { method: "POST" });
    expect(tokRes.status).toBe(201);
    const { token } = WebhookTokenResponse.parse(await tokRes.json());

    const hook = (t: string | null, body: unknown) => exports.default.fetch(`${BASE}/hooks/recipes/${id}/run`, {
      method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", ...(t ? { Authorization: `Bearer ${t}` } : {}) },
    });
    expect((await hook("wrong", { rigId: rig.rigId })).status).toBe(401);
    expect((await hook(null, { rigId: rig.rigId })).status).toBe(401);
    const row = await env.DB.prepare("SELECT webhook_token_hash AS h FROM recipes WHERE id = ?").bind(id).first<{ h: string }>();
    expect(row!.h).not.toBe(token);

    const ok = await hook(token, { rigId: rig.rigId });
    expect(ok.status).toBe(202);
    StartRunResponse.parse(await ok.json());
  });

  it("webhook without rigId uses the schedule's rig", async () => {
    const rig = await createRig("ios");
    const id = await createRecipe();
    await api(`/api/recipes/${id}/schedule`, put({ cron: "0 7 * * *", rigId: rig.rigId, params: {} }));
    const { token } = WebhookTokenResponse.parse(await (await api(`/api/recipes/${id}/webhook-token`, { method: "POST" })).json());
    const res = await exports.default.fetch(`${BASE}/hooks/recipes/${id}/run`, { method: "POST", body: "{}",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(202);
    const { runId } = StartRunResponse.parse(await res.json());
    const r = await env.DB.prepare("SELECT rig_id FROM runs WHERE id = ?").bind(runId).first<{ rig_id: string }>();
    expect(r!.rig_id).toBe(rig.rigId);
  });
});

describe("schedules", () => {
  it("PUT /api/recipes/:id/schedule validates cron and can remove the schedule", async () => {
    const rig = await createRig("ios");
    const id = await createRecipe();
    expect((await api(`/api/recipes/${id}/schedule`, put({ cron: "61 * * * *", rigId: rig.rigId }))).status).toBe(400);
    expect((await api(`/api/recipes/${id}/schedule`, put({ cron: "0 7 * * *", rigId: "nope" }))).status).toBe(404);

    const res = await api(`/api/recipes/${id}/schedule`, put({ cron: "0 7 * * *", rigId: rig.rigId, params: {} }));
    expect(res.status).toBe(200);
    expect(RecipeSummary.parse(await res.json()).schedule).toEqual({ cron: "0 7 * * *", rigId: rig.rigId, params: {}, phoneId: `ph_${rig.rigId}`,
      needsPhone: false });

    const del = await api(`/api/recipes/${id}/schedule`, put({ cron: null, rigId: rig.rigId }));
    expect(RecipeSummary.parse(await del.json()).schedule).toBeNull();
  });

  it("scheduler starts due schedules once per minute and advances next_run_at", async () => {
    const rig = await createRig("ios");
    const id = await createRecipe();
    await api(`/api/recipes/${id}/schedule`, put({ cron: "*/5 * * * *", rigId: rig.rigId, params: {} }));
    const now = Date.parse("2026-11-12T10:00:30Z");
    await env.DB.prepare("UPDATE schedules SET next_run_at = ? WHERE recipe_id = ?").bind(Date.parse("2026-11-12T10:00:00Z"), id).run();

    const controller = { scheduledTime: now, cron: "* * * * *", type: "scheduled", noRetry() {} } as unknown as ScheduledController;
    const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
    await handleScheduled(controller, env, ctx);
    await handleScheduled(controller, env, ctx); // same minute again: nothing new

    const runs = await env.DB.prepare("SELECT * FROM runs WHERE recipe_id = ?").bind(id).all();
    expect(runs.results).toHaveLength(1);
    const s = await env.DB.prepare("SELECT next_run_at FROM schedules WHERE recipe_id = ?").bind(id).first<{ next_run_at: number }>();
    expect(new Date(s!.next_run_at).toISOString()).toBe("2026-11-12T10:05:00.000Z");
  });

  it("a busy rig skips the slot but still advances next_run_at", async () => {
    const rig = await createRig("ios");
    const id = await createRecipe();
    await api(`/api/recipes/${id}/schedule`, put({ cron: "0 * * * *", rigId: rig.rigId, params: {} }));
    expect(await hubFor(env, rig.rigId).claimRun("busy2")).toBe(true);
    const now = Date.parse("2026-11-12T10:00:30Z");
    await env.DB.prepare("UPDATE schedules SET next_run_at = ? WHERE recipe_id = ?").bind(now - 30_000, id).run();
    const controller = { scheduledTime: now } as unknown as ScheduledController;
    await handleScheduled(controller, env, {} as ExecutionContext);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM runs WHERE recipe_id = ?").bind(id).first<{ n: number }>())!.n).toBe(0);
    const s = await env.DB.prepare("SELECT next_run_at FROM schedules WHERE recipe_id = ?").bind(id).first<{ next_run_at: number }>();
    expect(new Date(s!.next_run_at).toISOString()).toBe("2026-11-12T11:00:00.000Z");
  });
});
