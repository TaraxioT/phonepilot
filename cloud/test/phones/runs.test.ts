// Tasks and routines by phone: needs_clicker, run rows with the phone's id and name, StartAgentRun by phone, runs
// filtered by phone, routines run / scheduled / webhooked by phone, schedules that need a phone.
import { env } from "cloudflare:workers";
import { introspectWorkflow } from "cloudflare:test";
import {
  ApiError, type RecipeDraft, RecipeSummary, RunListResponse, SaveRecipeResponse, StartRunResponse, WebhookTokenResponse,
} from "@phonepilot/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getRun } from "../../src/db.js";
import { hubFor } from "../../src/hub/client.js";
import { handleScheduled } from "../../src/recipes/scheduler.js";
import { runDeps } from "../../src/routes/api.js";
import { exports } from "cloudflare:workers";
import { api, BASE, createRig, internal } from "../routes/helpers.js";
import { addClicker, addPhone, apiPost, linkedPhone } from "./helpers.js";

const startAgentRun = vi.fn<typeof runDeps.startAgentRun>();
runDeps.startAgentRun = startAgentRun;

let wf: Awaited<ReturnType<typeof introspectWorkflow>>;
beforeEach(async () => {
  startAgentRun.mockReset().mockResolvedValue(undefined);
  wf = await introspectWorkflow(env.RECIPE_RUN);
});
afterEach(async () => { await wf.dispose(); });

const NEEDS = "Attach a Phonepilot Keyboard so the AI can work on this phone.";
async function expectNeedsClicker(res: Response, detail: RegExp | string = NEEDS): Promise<void> {
  expect(res.status, await res.clone().text()).toBe(409);
  const body = ApiError.parse(await res.json());
  expect(body.error).toBe("needs_clicker");
  if (typeof detail === "string") expect(body.detail).toBe(detail);
  else expect(body.detail).toMatch(detail);
}

describe("POST /api/runs by phone", () => {
  it("a phone without a Clicker → 409 needs_clicker; nothing starts", async () => {
    const p = await addPhone();
    await expectNeedsClicker(await apiPost("/api/runs", { phoneId: p.phoneId, prompt: "Open Settings" }));
    await expectNeedsClicker(await internal("/internal/runs", { method: "POST", body: JSON.stringify({ phoneId: p.phoneId, prompt: "x" }) }));
    expect(startAgentRun).not.toHaveBeenCalled();
    expect((await apiPost("/api/runs", { phoneId: "ph_nope", prompt: "x" })).status).toBe(404);
    expect((await apiPost("/api/runs", { prompt: "x" })).status).toBe(400);
  });

  it("a phone whose Clicker serves another phone → needs_clicker (Use it here); a Clicker serving none (legacy rigId) too", async () => {
    const c = await addClicker();
    const a = await linkedPhone(c.clickerId, "android");
    await linkedPhone(c.clickerId, "ios");
    await expectNeedsClicker(await apiPost("/api/runs", { phoneId: a.phoneId, prompt: "x" }), /Use it here/);
    const lonely = await addClicker();
    await expectNeedsClicker(await apiPost("/api/runs", { rigId: lonely.clickerId, prompt: "x" }), /No phone is using this Phonepilot Keyboard/);
  });

  it("the served phone → 201; the run row and StartAgentRun carry the phone's id and name; GET /api/runs?phoneId=", async () => {
    const c = await addClicker();
    const p = await linkedPhone(c.clickerId, "ios", "Zoë's iPhone");
    const res = await apiPost("/api/runs", { phoneId: p.phoneId, prompt: "Text Mum" });
    expect(res.status).toBe(201);
    const { runId } = StartRunResponse.parse(await res.json());
    expect(startAgentRun.mock.calls[0]![1]).toEqual({ runId, rigId: c.clickerId, phoneId: p.phoneId, phoneName: "Zoë's iPhone", kind: "agent",
      prompt: "Text Mum", platform: "ios" });
    expect(await getRun(env.DB, runId)).toMatchObject({ rigId: c.clickerId, phoneId: p.phoneId, phoneName: "Zoë's iPhone", status: "queued" });
    expect((await hubFor(env, c.clickerId).status()).activeRunId).toBe(runId);
    const list = RunListResponse.parse(await (await api(`/api/runs?phoneId=${p.phoneId}`)).json());
    expect(list.runs.map((r) => r.id)).toEqual([runId]);
    // While it runs: a second task on the Clicker → 409; the phone's summary shows it.
    expect((await apiPost("/api/runs", { phoneId: p.phoneId, prompt: "again" })).status).toBe(409);
    expect((await (await api(`/api/phones/${p.phoneId}`)).json() as { activeRunId: string }).activeRunId).toBe(runId);
    // Stop from the phone's route ends it and frees the Clicker.
    expect((await apiPost(`/api/phones/${p.phoneId}/stop`)).status).toBe(200);
    expect((await getRun(env.DB, runId))!.status).toBe("cancelled");
    expect((await apiPost(`/api/phones/${p.phoneId}/resume`)).status).toBe(200);
  });

  it("legacy rigId runs on that Clicker's served phone; /internal/runs is the same route", async () => {
    const rig = await createRig("android", "legacy");
    const res = await apiPost("/api/runs", { rigId: rig.rigId, prompt: "x" });
    expect(res.status).toBe(201);
    const { runId } = StartRunResponse.parse(await res.json());
    expect(await getRun(env.DB, runId)).toMatchObject({ phoneId: `ph_${rig.rigId}`, phoneName: "legacy" });
    await hubFor(env, rig.rigId).releaseRun(runId);
    const viaInternal = await internal("/internal/runs", { method: "POST", body: JSON.stringify({ phoneId: `ph_${rig.rigId}`, prompt: "y" }) });
    expect(viaInternal.status).toBe(201);
    expect((await exports.default.fetch(`${BASE}/internal/runs`, { method: "POST", body: "{}" })).status).toBe(401);
  });
});

const draft = (over: Partial<RecipeDraft> = {}): RecipeDraft => ({
  name: "Go home", platform: "android", params: {}, steps: [{ op: "system", action: "home" }], ...over,
});
async function createRecipe(d: RecipeDraft = draft()): Promise<string> {
  const res = await apiPost("/api/recipes", d);
  expect(res.status).toBe(201);
  return SaveRecipeResponse.parse(await res.json()).recipeId;
}
const put = (path: string, data: unknown) => api(path, { method: "PUT", body: JSON.stringify(data) });
const recipe = async (id: string) => RecipeSummary.parse(await (await api(`/api/recipes/${id}`)).json().then((d) => (d as { recipe: unknown }).recipe));

describe("routines by phone", () => {
  it("run on a phone: the run row has the phone; the routine remembers it as its default phone", async () => {
    const c = await addClicker();
    const p = await linkedPhone(c.clickerId, "android", "iQOO");
    const id = await createRecipe();
    expect((await recipe(id)).phoneId).toBeNull();
    const res = await apiPost(`/api/recipes/${id}/run`, { phoneId: p.phoneId });
    expect(res.status).toBe(202);
    const { runId } = StartRunResponse.parse(await res.json());
    expect(await getRun(env.DB, runId)).toMatchObject({ kind: "recipe", rigId: c.clickerId, phoneId: p.phoneId, phoneName: "iQOO" });
    expect((await recipe(id)).phoneId).toBe(p.phoneId);
  });

  it("a phone without a Clicker → 409 needs_clicker; the wrong kind of phone → 400", async () => {
    const solo = await addPhone();
    const id = await createRecipe();
    await expectNeedsClicker(await apiPost(`/api/recipes/${id}/run`, { phoneId: solo.phoneId }));
    const c = await addClicker();
    const iphone = await linkedPhone(c.clickerId, "ios");
    expect((await apiPost(`/api/recipes/${id}/run`, { phoneId: iphone.phoneId })).status).toBe(400);
  });

  it("a schedule runs on a phone; deleting the phone pauses it (needsPhone) and the cron skips it", async () => {
    const c = await addClicker();
    const p = await linkedPhone(c.clickerId, "android");
    const id = await createRecipe();
    const res = await put(`/api/recipes/${id}/schedule`, { cron: "*/5 * * * *", phoneId: p.phoneId, params: {} });
    expect(res.status).toBe(200);
    expect(RecipeSummary.parse(await res.json()).schedule).toEqual({ cron: "*/5 * * * *", rigId: c.clickerId, params: {}, phoneId: p.phoneId,
      needsPhone: false });

    expect((await api(`/api/phones/${p.phoneId}`, { method: "DELETE" })).status).toBe(204);
    const paused = await recipe(id);
    expect(paused.schedule).toMatchObject({ phoneId: null, needsPhone: true });
    expect(paused.phoneId).toBeNull();
    const before = await env.DB.prepare("SELECT next_run_at FROM schedules WHERE recipe_id = ?").bind(id).first<{ next_run_at: number }>();
    const runsBefore = (await env.DB.prepare("SELECT COUNT(*) AS c FROM runs WHERE recipe_id = ?").bind(id).first<{ c: number }>())!.c;
    await handleScheduled({ scheduledTime: before!.next_run_at + 1, cron: "* * * * *", noRetry() {} } as ScheduledController, env, {} as ExecutionContext);
    expect((await env.DB.prepare("SELECT COUNT(*) AS c FROM runs WHERE recipe_id = ?").bind(id).first<{ c: number }>())!.c).toBe(runsBefore);
    expect((await env.DB.prepare("SELECT next_run_at FROM schedules WHERE recipe_id = ?").bind(id).first<{ next_run_at: number }>())!.next_run_at)
      .toBe(before!.next_run_at);

    // Picking a phone again resumes it.
    const q = await linkedPhone(c.clickerId, "android");
    const again = await put(`/api/recipes/${id}/schedule`, { cron: "*/5 * * * *", phoneId: q.phoneId });
    expect(RecipeSummary.parse(await again.json()).schedule).toMatchObject({ phoneId: q.phoneId, needsPhone: false });
  });

  it("the cron starts a due schedule on its phone (resolved to the Clicker when the run starts)", async () => {
    const c = await addClicker();
    const p = await linkedPhone(c.clickerId, "android", "Pixel");
    const id = await createRecipe();
    await put(`/api/recipes/${id}/schedule`, { cron: "*/5 * * * *", phoneId: p.phoneId });
    const { next_run_at } = (await env.DB.prepare("SELECT next_run_at FROM schedules WHERE recipe_id = ?").bind(id).first<{ next_run_at: number }>())!;
    await handleScheduled({ scheduledTime: next_run_at, cron: "* * * * *", noRetry() {} } as ScheduledController, env, {} as ExecutionContext);
    const run = await env.DB.prepare("SELECT rig_id, phone_id, phone_name FROM runs WHERE recipe_id = ?").bind(id).first();
    expect(run).toEqual({ rig_id: c.clickerId, phone_id: p.phoneId, phone_name: "Pixel" });
  });

  it("schedule validation: unknown phone → 404; wrong kind → 400; legacy rigId → that Clicker's served phone", async () => {
    const id = await createRecipe();
    expect((await put(`/api/recipes/${id}/schedule`, { cron: "0 7 * * *", phoneId: "ph_nope" })).status).toBe(404);
    expect((await put(`/api/recipes/${id}/schedule`, { cron: "0 7 * * *" })).status).toBe(400);
    const c = await addClicker();
    const iphone = await linkedPhone(c.clickerId, "ios");
    expect((await put(`/api/recipes/${id}/schedule`, { cron: "0 7 * * *", phoneId: iphone.phoneId })).status).toBe(400);
    const rig = await createRig("android");
    const legacy = await put(`/api/recipes/${id}/schedule`, { cron: "0 7 * * *", rigId: rig.rigId });
    expect(RecipeSummary.parse(await legacy.json()).schedule).toMatchObject({ rigId: rig.rigId, phoneId: `ph_${rig.rigId}`, needsPhone: false });
  });

  it("a webhook without a phone runs on the routine's default phone", async () => {
    const c = await addClicker();
    const p = await linkedPhone(c.clickerId, "android");
    const id = await createRecipe();
    const first = StartRunResponse.parse(await (await apiPost(`/api/recipes/${id}/run`, { phoneId: p.phoneId })).json());
    await hubFor(env, c.clickerId).releaseRun(first.runId);
    const { token } = WebhookTokenResponse.parse(await (await apiPost(`/api/recipes/${id}/webhook-token`)).json());
    const res = await exports.default.fetch(`${BASE}/hooks/recipes/${id}/run`, { method: "POST", body: JSON.stringify({ params: {} }),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
    expect(res.status).toBe(202);
    const { runId } = StartRunResponse.parse(await res.json());
    expect((await getRun(env.DB, runId))!.phoneId).toBe(p.phoneId);
  });
});
