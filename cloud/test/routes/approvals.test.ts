import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { Approval, ApprovalStatusResponse, CreateApprovalResponse, StoredRunEvent, UiMessage } from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import { insertRun, newRunId } from "../../src/db.js";
import { hubFor } from "../../src/hub/client.js";
import type { DeviceHub } from "../../src/hub/DeviceHub.js";
import { openUi, sleep } from "../hub/sockets.js";
import { api, createRig, internal } from "./helpers.js";

const post = (fn: typeof api, path: string, data: unknown) => fn(path, { method: "POST", body: JSON.stringify(data) });

async function setup() {
  const rig = await createRig();
  const runId = newRunId();
  await insertRun(env.DB, { id: runId, rigId: rig.rigId, kind: "agent", status: "running", prompt: "p", recipeId: null, recipeVersion: null,
    summary: null, startedAt: Date.now(), endedAt: null });
  return { rig, runId };
}

async function createApproval(rigId: string, runId: string): Promise<string> {
  const res = await post(internal, "/internal/approvals", { runId, rigId, summary: "Tap Send to Mom", frameKey: null });
  expect(res.status).toBe(201);
  return CreateApprovalResponse.parse(await res.json()).approvalId;
}

const runStatus = async (id: string) => (await env.DB.prepare("SELECT status FROM runs WHERE id = ?").bind(id).first<{ status: string }>())!.status;

describe("approvals", () => {
  it("approval created → RunEvent approval pending pushed to ui", async () => {
    const { rig, runId } = await setup();
    const ui = await openUi(rig.rigId);
    const approvalId = await createApproval(rig.rigId, runId);
    const ev = StoredRunEvent.parse((await ui.next<{ event: unknown }>((m) => m.t === "event")).event);
    expect(ev).toMatchObject({ runId, event: { type: "approval", approvalId, status: "pending", summary: "Tap Send to Mom" } });
    expect(await runStatus(runId)).toBe("waiting_approval");
    const list = await (await api("/api/approvals?status=pending")).json<{ approvals: Approval[] }>();
    expect(list.approvals.map((a) => a.id)).toContain(approvalId);
  });

  it("GET /internal/approvals/:id?waitMs=… long-polls and returns approved after POST /api/approvals/:id", async () => {
    const { rig, runId } = await setup();
    const approvalId = await createApproval(rig.rigId, runId);
    const started = Date.now();
    const poll = internal(`/internal/approvals/${approvalId}?waitMs=5000`);
    await sleep(150);
    const decided = await post(api, `/api/approvals/${approvalId}`, { decision: "approved" });
    expect(decided.status).toBe(200);
    expect(Approval.parse(await decided.json())).toMatchObject({ id: approvalId, status: "approved" });
    const res = await poll;
    expect(ApprovalStatusResponse.parse(await res.json())).toEqual({ status: "approved" });
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
    expect(Date.now() - started).toBeLessThan(4000);
    expect(await runStatus(runId)).toBe("running");
  });

  it("GET /internal/approvals/:id returns pending after waitMs when undecided", async () => {
    const { rig, runId } = await setup();
    const approvalId = await createApproval(rig.rigId, runId);
    const started = Date.now();
    const res = await internal(`/internal/approvals/${approvalId}?waitMs=200`);
    expect(await res.json()).toEqual({ status: "pending" });
    expect(Date.now() - started).toBeGreaterThanOrEqual(190);
  });

  it("approval older than 10 min → expired", async () => {
    const { rig, runId } = await setup();
    const approvalId = await createApproval(rig.rigId, runId);
    await runInDurableObject(hubFor(env, rig.rigId), (_h: DeviceHub, state) => {
      state.storage.sql.exec("UPDATE approvals SET created_at = created_at - 600001 WHERE id = ?", approvalId);
    });
    const res = await internal(`/internal/approvals/${approvalId}?waitMs=5000`);
    expect(await res.json()).toEqual({ status: "expired" });
    expect((await env.DB.prepare("SELECT status FROM approvals WHERE id = ?").bind(approvalId).first<{ status: string }>())!.status).toBe("expired");
    const late = await post(api, `/api/approvals/${approvalId}`, { decision: "approved" });
    expect(late.status).toBe(409);
  });

  it("the expiry alarm expires overdue approvals and wakes pollers", async () => {
    const { rig, runId } = await setup();
    const approvalId = await createApproval(rig.rigId, runId);
    const hub = hubFor(env, rig.rigId);
    const poll = hub.waitApproval(approvalId, 5000);
    await sleep(50);
    await runInDurableObject(hub, (_h: DeviceHub, state) => {
      state.storage.sql.exec("UPDATE approvals SET created_at = created_at - 600001 WHERE id = ?", approvalId);
    });
    expect(await runDurableObjectAlarm(hub)).toBe(true);
    expect(await poll).toEqual({ status: "expired" });
  });

  it("deciding an approval twice is a no-op (second returns 409, status unchanged)", async () => {
    const { rig, runId } = await setup();
    const approvalId = await createApproval(rig.rigId, runId);
    const [a, b] = await Promise.all([
      post(api, `/api/approvals/${approvalId}`, { decision: "approved" }),
      post(api, `/api/approvals/${approvalId}`, { decision: "denied" }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const winner = a.status === 200 ? "approved" : "denied";
    const again = await post(api, `/api/approvals/${approvalId}`, { decision: winner === "approved" ? "denied" : "approved" });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: "conflict" });
    expect(await (await internal(`/internal/approvals/${approvalId}?waitMs=0`)).json()).toEqual({ status: winner });
    const events = await env.DB.prepare("SELECT json FROM run_events WHERE run_id = ?").bind(runId).all<{ json: string }>();
    expect(events.results.filter((r) => JSON.parse(r.json).status !== "pending")).toHaveLength(1);
  });

  it("bad decision → 400, unknown approval → 404", async () => {
    const { rig, runId } = await setup();
    const approvalId = await createApproval(rig.rigId, runId);
    expect((await post(api, `/api/approvals/${approvalId}`, { decision: "maybe" })).status).toBe(400);
    expect((await post(api, "/api/approvals/nope", { decision: "approved" })).status).toBe(404);
    expect((await internal("/internal/approvals/nope")).status).toBe(404);
  });
});

describe("run events", () => {
  it("POST /internal/runs/:id/events persists with increasing seq", async () => {
    const { runId } = await setup();
    for (const text of ["one", "two", "three"]) {
      const res = await post(internal, `/internal/runs/${runId}/events`, { type: "agent_text", text });
      expect(res.status).toBe(204);
    }
    const rows = await env.DB.prepare("SELECT seq, json FROM run_events WHERE run_id = ? ORDER BY seq").bind(runId).all<{ seq: number; json: string }>();
    expect(rows.results.map((r) => r.seq)).toEqual([1, 2, 3]);
    expect(rows.results.map((r) => JSON.parse(r.json).text)).toEqual(["one", "two", "three"]);
  });

  it("invalid event → 400, unknown run → 404", async () => {
    const { runId } = await setup();
    expect((await post(internal, `/internal/runs/${runId}/events`, { type: "nope" })).status).toBe(400);
    expect((await post(internal, "/internal/runs/nope/events", { type: "agent_text", text: "x" })).status).toBe(404);
  });

  it("status and done events update the run row; done releases the rig", async () => {
    const { rig, runId } = await setup();
    const hub = hubFor(env, rig.rigId);
    await hub.claimRun(runId);
    await post(internal, `/internal/runs/${runId}/events`, { type: "status", status: "running" });
    await post(internal, `/internal/runs/${runId}/events`, { type: "done", outcome: "succeeded", summary: "Sent it" });
    const row = await env.DB.prepare("SELECT status, summary, ended_at FROM runs WHERE id = ?").bind(runId).first<Record<string, unknown>>();
    expect(row).toMatchObject({ status: "succeeded", summary: "Sent it" });
    expect(row!.ended_at).toBeTypeOf("number");
    expect((await hub.status()).activeRunId).toBeNull();
  });
});
