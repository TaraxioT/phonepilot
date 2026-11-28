// Removing strays: DELETE /api/rigs/:rigId (a rig whose board never connected, with no runs) and
// DELETE /api/rigs/:rigId/phones/:phoneId (an inactive phone that isn't the board's last).
import { env } from "cloudflare:workers";
import { AddPhoneResponse, ApiError, RigListResponse, RigStatus } from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import { phoneForToken } from "../../src/auth.js";
import { hubFor } from "../../src/hub/client.js";
import { openBridge, openPhone, openUi, sleep } from "../hub/sockets.js";
import { api, createRig } from "./helpers.js";

async function waitFor(cond: () => Promise<boolean> | boolean, timeoutMs = 2000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error("condition not met");
    await sleep(10);
  }
}

async function addPhone(rigId: string, name?: string): Promise<AddPhoneResponse> {
  const res = await api(`/api/rigs/${rigId}/phones`, { method: "POST", body: name ? JSON.stringify({ name }) : undefined });
  if (res.status !== 201) throw new Error(`addPhone ${res.status} ${await res.text()}`);
  return AddPhoneResponse.parse(await res.json());
}

async function expectConflict(res: Response, detail: RegExp): Promise<void> {
  expect(res.status).toBe(409);
  const body = ApiError.parse(await res.json());
  expect(body.error).toBe("conflict");
  expect(body.detail).toMatch(detail);
}

const count = async (sql: string, id: string) => (await env.DB.prepare(sql).bind(id).first<{ c: number }>())!.c;

describe("DELETE /api/rigs/:rigId", () => {
  it("removes a rig whose board never connected: rig and phone rows gone, hub wiped, phone socket closed", async () => {
    const rig = await createRig("ios", "Phone 2");
    const extra = await addPhone(rig.rigId);
    const phone = await openPhone(rig.rigId, rig.phoneToken, "ios");
    await waitFor(async () => (await hubFor(env, rig.rigId).status()).phone.online);

    const res = await api(`/api/rigs/${rig.rigId}`, { method: "DELETE" });
    expect(res.status).toBe(204);
    expect(await phone.closed).toMatchObject({ code: 4004 });
    expect(await count("SELECT COUNT(*) AS c FROM rigs WHERE id = ?", rig.rigId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS c FROM phones WHERE clicker_id = ?", rig.rigId)).toBe(0);
    expect((await phoneForToken(env, extra.phoneToken))?.id ?? null).toBeNull();
    const list = RigListResponse.parse(await (await api("/api/rigs")).json());
    expect(list.rigs.some((r) => r.id === rig.rigId)).toBe(false);
    // The hub's storage is empty (a fresh state), and it still works afterwards.
    const after = await hubFor(env, rig.rigId).status();
    expect(after.bridge.lastSeen).toBeNull();
    expect(after.phones ?? []).toEqual([]);
    // Gone: a second delete is 404.
    expect((await api(`/api/rigs/${rig.rigId}`, { method: "DELETE" })).status).toBe(404);
  });

  it("409 once a board has connected (even after it went offline); nothing deleted", async () => {
    const rig = await createRig("ios");
    const bridge = await openBridge(rig.rigId, rig.bridgeToken);
    await waitFor(async () => (await hubFor(env, rig.rigId).status()).bridge.online);
    await expectConflict(await api(`/api/rigs/${rig.rigId}`, { method: "DELETE" }), /Phonepilot Keyboard has connected/);
    bridge.ws.close(1000, "bye");
    await waitFor(async () => !(await hubFor(env, rig.rigId).status()).bridge.online);
    await expectConflict(await api(`/api/rigs/${rig.rigId}`, { method: "DELETE" }), /Phonepilot Keyboard has connected/);
    expect(await count("SELECT COUNT(*) AS c FROM rigs WHERE id = ?", rig.rigId)).toBe(1);
    expect((await hubFor(env, rig.rigId).status()).bridge.lastSeen).not.toBeNull();
  });

  it("409 for a rig with runs, or with a recipe scheduled on it", async () => {
    const withRun = await createRig("android");
    await env.DB.prepare(`INSERT INTO runs (id, rig_id, kind, status, prompt, recipe_id, recipe_version, summary, started_at, ended_at)
      VALUES (?, ?, 'agent', 'succeeded', 'x', NULL, NULL, NULL, ?, ?)`).bind(`run_${withRun.rigId}`, withRun.rigId, Date.now(), Date.now()).run();
    await expectConflict(await api(`/api/rigs/${withRun.rigId}`, { method: "DELETE" }), /tasks/);

    const scheduled = await createRig("android");
    await env.DB.prepare("INSERT INTO schedules (recipe_id, rig_id, cron, params_json, next_run_at) VALUES (?, ?, '0 9 * * *', '{}', ?)")
      .bind(`rcp_${scheduled.rigId}`, scheduled.rigId, Date.now() + 60_000).run();
    await expectConflict(await api(`/api/rigs/${scheduled.rigId}`, { method: "DELETE" }), /scheduled/);
    expect(await count("SELECT COUNT(*) AS c FROM rigs WHERE id = ?", scheduled.rigId)).toBe(1);
  });

  it("unknown rig → 404; without Access → 401", async () => {
    expect((await api("/api/rigs/no-such-rig", { method: "DELETE" })).status).toBe(404);
    const rig = await createRig();
    const { exports } = await import("cloudflare:workers");
    const res = await exports.default.fetch(`https://phonepilot.test/api/rigs/${rig.rigId}`, { method: "DELETE" });
    expect(res.status).toBe(401);
  });
});

describe("DELETE /api/rigs/:rigId/phones/:phoneId", () => {
  it("removes an inactive phone: row gone, its socket closed, token dead, status pushed without it", async () => {
    const rig = await createRig("ios", "board");
    const second = await addPhone(rig.rigId, "Phone 3");
    const ui = await openUi(rig.rigId);
    await ui.next((m) => m.t === "status");
    const phone = await openPhone(rig.rigId, second.phoneToken, "android");
    const hub = hubFor(env, rig.rigId);
    await waitFor(async () => (await hub.status()).phones!.find((p) => p.id === second.phoneId)!.online);

    const res = await api(`/api/rigs/${rig.rigId}/phones/${second.phoneId}`, { method: "DELETE" });
    expect(res.status).toBe(204);
    expect(await phone.closed).toMatchObject({ code: 4004 });
    expect(await count("SELECT COUNT(*) AS c FROM phones WHERE id = ?", second.phoneId)).toBe(0);
    expect((await phoneForToken(env, second.phoneToken))?.id ?? null).toBeNull();
    const pushed = await ui.next((m) => m.t === "status" && !((m.status as RigStatus).phones ?? []).some((p) => p.id === second.phoneId));
    expect(((pushed.status as RigStatus).phones ?? []).map((p) => p.id)).toEqual([`ph_${rig.rigId}`]);
    expect((await hub.status()).phones!.map((p) => p.id)).toEqual([`ph_${rig.rigId}`]);
    ui.ws.close();
  });

  it("409 for the active phone and for the board's last phone; 404 for a phone of another rig", async () => {
    const rig = await createRig("ios", "board");
    const firstId = `ph_${rig.rigId}`;
    await expectConflict(await api(`/api/rigs/${rig.rigId}/phones/${firstId}`, { method: "DELETE" }), /has the Phonepilot Keyboard/);

    const second = await addPhone(rig.rigId);
    await expectConflict(await api(`/api/rigs/${rig.rigId}/phones/${firstId}`, { method: "DELETE" }), /has the Phonepilot Keyboard/);
    expect((await api(`/api/rigs/${rig.rigId}/phones/${second.phoneId}`, { method: "DELETE" })).status).toBe(204);
    expect(await count("SELECT COUNT(*) AS c FROM phones WHERE clicker_id = ?", rig.rigId)).toBe(1);

    const other = await createRig("ios");
    expect((await api(`/api/rigs/${rig.rigId}/phones/ph_${other.rigId}`, { method: "DELETE" })).status).toBe(404);
    expect((await api(`/api/rigs/no-such-rig/phones/${firstId}`, { method: "DELETE" })).status).toBe(404);
  });

  it("also deletes a backfilled phone's legacy rig_phones row, so a rollback can't revive its token", async () => {
    const rig = await createRig("ios", "board");
    const second = await addPhone(rig.rigId, "Old phone");
    // A phone paired before phones-first: 0004 copied it from rig_phones, which the previous Worker still reads.
    await env.DB.prepare("INSERT INTO rig_phones (id, rig_id, name, platform, token_hash, created_at) VALUES (?, ?, 'Old phone', 'android', 'h', 0)")
      .bind(second.phoneId, rig.rigId).run();
    expect((await api(`/api/rigs/${rig.rigId}/phones/${second.phoneId}`, { method: "DELETE" })).status).toBe(204);
    expect(await count("SELECT COUNT(*) AS c FROM rig_phones WHERE id = ?", second.phoneId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS c FROM phones WHERE id = ?", second.phoneId)).toBe(0);
  });

  it("the board's last phone that isn't active (no active phone in D1) → 409", async () => {
    const rig = await createRig("ios", "board");
    await env.DB.prepare("UPDATE rigs SET active_phone_id = 'ph_gone' WHERE id = ?").bind(rig.rigId).run();
    await expectConflict(await api(`/api/rigs/${rig.rigId}/phones/ph_${rig.rigId}`, { method: "DELETE" }), /only phone/);
  });
});

describe("RigStatus.you", () => {
  it("is never on /api responses", async () => {
    const rig = await createRig();
    const list = RigListResponse.parse(await (await api("/api/rigs")).json());
    expect(list.rigs.find((r) => r.id === rig.rigId)!.status.you).toBeUndefined();
  });
});
