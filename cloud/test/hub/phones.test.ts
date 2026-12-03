// One board, several phones: per-phone sockets, the active phone, switching (set_mode) and adding phones.
import { env, exports } from "cloudflare:workers";
import type { D1Migration } from "cloudflare:test";
import { AddPhoneResponse, ApiError, CmdEnvelope, hubErrorCode, RigStatus } from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import { phoneForToken, sha256Hex, newToken } from "../../src/auth.js";
import { hubFor } from "../../src/hub/client.js";
import { api, BASE, createRig } from "../routes/helpers.js";
import { autoAck, bridgeHello, openBridge, openPhone, openSocket, openUi, sleep, type TestSocket } from "./sockets.js";

const is = (t: string) => (m: Record<string, unknown>) => m.t === t;
const isSetMode = (m: Record<string, unknown>) => m.t === "cmd" && (m.cmd as { op: string }).op === "set_mode";

async function waitFor(cond: () => Promise<boolean> | boolean, timeoutMs = 2000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error("condition not met");
    await sleep(10);
  }
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try { await p; } catch (e) { return e; }
  throw new Error("expected a rejection");
}

async function addPhone(rigId: string, name?: string): Promise<AddPhoneResponse> {
  const res = await api(`/api/rigs/${rigId}/phones`, { method: "POST", body: name ? JSON.stringify({ name }) : undefined });
  if (res.status !== 201) throw new Error(`addPhone ${res.status} ${await res.text()}`);
  return AddPhoneResponse.parse(await res.json());
}

const switchTo = (rigId: string, phoneId: string) =>
  api(`/api/rigs/${rigId}/active-phone`, { method: "POST", body: JSON.stringify({ phoneId }) });

/** Answers every frame_req on `phone` with a tiny frame. */
function answerFrames(phone: TestSocket): void {
  phone.ws.addEventListener("message", (e) => {
    const m = JSON.parse(String(e.data)) as { t: string; id: string };
    if (m.t !== "frame_req") return;
    phone.send({ t: "frame", id: m.id, w: 10, h: 20, ts: Date.now(), jpegB64: btoa("jpeg"), ocr: [] });
  });
}

/** An iOS rig (first phone: iPhone, active) plus a second phone that says hello as android. */
async function rigWithTwoPhones() {
  const rig = await createRig("ios", "board");
  const second = await addPhone(rig.rigId, "iQOO");
  const hub = hubFor(env, rig.rigId);
  const iphone = await openPhone(rig.rigId, rig.phoneToken, "ios");
  const iqoo = await openPhone(rig.rigId, second.phoneToken, "android", { events: true });
  await waitFor(async () => ((await hub.status()).phones ?? []).filter((p) => p.online).length === 2);
  await waitFor(async () => (await hub.status()).phones!.find((p) => p.id === second.phoneId)!.platform === "android");
  return { rig, second, hub, iphone, iqoo, firstId: `ph_${rig.rigId}` };
}

describe("migrations 0003 + 0004 backfill", () => {
  it("an older rig's phone keeps its token: it becomes the rig's first, active, attached phone", async () => {
    const rigId = `legacy_${Date.now()}`;
    const phoneToken = newToken();
    // A rig as it was stored before 0003 (no rig_phones row, no active phone).
    await env.DB.prepare("INSERT INTO rigs (id, name, platform, bridge_token_hash, phone_token_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(rigId, "iQOO", "android", await sha256Hex(newToken()), await sha256Hex(phoneToken), 1700000000000).run();
    const migration = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS.find((m) => m.name.startsWith("0003"))!;
    const backfill = migration.queries.filter((q) => /^\s*(--[^\n]*\n\s*)*(INSERT|UPDATE)/i.test(q));
    expect(backfill).toHaveLength(2);
    for (const q of backfill) await env.DB.prepare(q).run();
    for (const q of backfill) await env.DB.prepare(q).run(); // idempotent
    // 0004 copies rig_phones into phones (the table the new code reads).
    const m4 = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS.find((m) => m.name.startsWith("0004"))!;
    const backfill4 = m4.queries.filter((q) => /^\s*(--[^\n]*\n\s*)*(INSERT|UPDATE)/i.test(q));
    expect(backfill4).toHaveLength(3);
    for (const q of [...backfill4, ...backfill4]) await env.DB.prepare(q).run(); // idempotent

    const phones = await env.DB.prepare("SELECT id, name, platform, created_at FROM rig_phones WHERE rig_id = ?").bind(rigId).all();
    expect(phones.results).toEqual([{ id: `ph_${rigId}`, name: "iQOO", platform: "android", created_at: 1700000000000 }]);
    const rig = await env.DB.prepare("SELECT active_phone_id FROM rigs WHERE id = ?").bind(rigId).first<{ active_phone_id: string }>();
    expect(rig!.active_phone_id).toBe(`ph_${rigId}`);

    expect((await phoneForToken(env, phoneToken))?.id ?? null).toBe(`ph_${rigId}`);
    expect((await phoneForToken(env, newToken()))?.id ?? null).toBeNull();
    const phone = await openPhone(rigId, phoneToken, "android");
    const hub = hubFor(env, rigId);
    await waitFor(async () => (await hub.status()).phone.online);
    const status = await hub.status();
    expect(status.phone.platform).toBe("android");
    expect(status.phones).toEqual([{ id: `ph_${rigId}`, name: "iQOO", platform: "android", online: true, active: true, lastSeen: expect.any(Number),
      setup: expect.any(Object), attach: "attached", clickerConnected: false, passcode: false, shareLearned: false }]);
    phone.ws.close();
  });
});

describe("several phones on one rig", () => {
  it("createRig makes the first phone (named after the rig) and makes it active", async () => {
    const rig = await createRig("ios", "Kitchen");
    const row = await env.DB.prepare("SELECT active_phone_id FROM rigs WHERE id = ?").bind(rig.rigId).first<{ active_phone_id: string }>();
    expect(row!.active_phone_id).toBe(`ph_${rig.rigId}`);
    const status = await hubFor(env, rig.rigId).status();
    expect(status.phones).toEqual([{ id: `ph_${rig.rigId}`, name: "Kitchen", platform: "ios", online: false, active: true, lastSeen: null,
      setup: {}, attach: "attached", clickerConnected: false, passcode: false, shareLearned: false, handsAuto: false, hands: "unknown" }]);
  });

  it("RigStatus.phones lists every phone with online / active / lastSeen; phone describes the active one", async () => {
    const { rig, second, hub, iqoo, firstId } = await rigWithTwoPhones();
    const status = RigStatus.parse(await hub.status());
    expect(status.phones).toMatchObject([
      { id: firstId, name: "board", platform: "ios", online: true, active: true, lastSeen: expect.any(Number), attach: "attached" },
      { id: second.phoneId, name: "iQOO", platform: "android", online: true, active: false, lastSeen: expect.any(Number), attach: "pending" },
    ]);
    expect(status.phone).toMatchObject({ online: true, platform: "ios" });
    // The second phone's hello corrected its own row, not the rig's platform (it isn't active).
    expect((await env.DB.prepare("SELECT platform FROM phones WHERE id = ?").bind(second.phoneId).first())!.platform).toBe("android");
    expect((await env.DB.prepare("SELECT platform FROM rigs WHERE id = ?").bind(rig.rigId).first())!.platform).toBe("ios");

    iqoo.ws.close(1000, "bye");
    await waitFor(async () => !(await hub.status()).phones!.find((p) => p.id === second.phoneId)!.online);
    expect((await hub.status()).phone.online).toBe(true); // the active phone is unaffected
  });

  it("a new socket replaces only an older socket of the same phone", async () => {
    const { rig, hub, iphone, iqoo, firstId } = await rigWithTwoPhones();
    const again = await openPhone(rig.rigId, rig.phoneToken, "ios");
    expect(await iphone.closed).toMatchObject({ code: 4000 });
    await sleep(50);
    expect(iqoo.ws.readyState).toBe(WebSocket.OPEN);
    const status = await hub.status();
    expect(status.phones!.every((p) => p.online)).toBe(true);
    expect(status.phones!.find((p) => p.id === firstId)!.active).toBe(true);
    again.ws.close();
  });

  it("requests go to the active phone only; after a switch they go to the new one", async () => {
    const { rig, second, hub, iphone, iqoo } = await rigWithTwoPhones();
    answerFrames(iphone);
    answerFrames(iqoo);
    await hub.getFrame({ settleMs: 0 });
    expect(iphone.all(is("frame_req"))).toHaveLength(1);
    expect(iqoo.all(is("frame_req"))).toHaveLength(0);
    // The inactive phone has caps.events, the active iPhone hasn't: getTree follows the active phone.
    expect(hubErrorCode(await rejection(hub.getTree({})))).toBe("unsupported_on_platform");
    expect(iqoo.all(is("tree_req"))).toHaveLength(0);

    expect((await switchTo(rig.rigId, second.phoneId)).status).toBe(200);
    await hub.getFrame({ settleMs: 0 });
    expect(iqoo.all(is("frame_req"))).toHaveLength(1);
    expect(iphone.all(is("frame_req"))).toHaveLength(1);
  });

  it("the active phone offline → phone_offline even when another phone is online", async () => {
    const { rig, hub, iphone, iqoo } = await rigWithTwoPhones();
    answerFrames(iqoo);
    iphone.ws.close(1000, "bye");
    await waitFor(async () => !(await hub.status()).phone.online);
    expect(hubErrorCode(await rejection(hub.getFrame({ settleMs: 0 })))).toBe("phone_offline");
    expect(iqoo.all(is("frame_req"))).toHaveLength(0);
    expect((await hub.status()).phones!.filter((p) => p.online).map((p) => p.name)).toEqual(["iQOO"]);
    expect(rig.rigId).toBeTruthy();
  });
});

describe("POST /api/rigs/:rigId/active-phone", () => {
  it("switching sends set_mode for the new phone's platform and moves the rig's platform to it", async () => {
    const { rig, second, hub, firstId } = await rigWithTwoPhones();
    const bridge = await openBridge(rig.rigId, rig.bridgeToken); // abs_mouse: right for the active iPhone
    autoAck(bridge);
    await waitFor(async () => (await hub.status()).bridge.mode === "abs_mouse");
    await sleep(50);
    expect(bridge.all(isSetMode)).toHaveLength(0);
    const ui = await openUi(rig.rigId);
    await ui.next(is("status"));

    const res = await switchTo(rig.rigId, second.phoneId);
    expect(res.status).toBe(200);
    const status = RigStatus.parse(await res.json());
    expect(status.phones!.find((p) => p.active)!.id).toBe(second.phoneId);
    expect(status.phone).toMatchObject({ online: true, platform: "android" });
    expect(CmdEnvelope.parse(await bridge.next(isSetMode)).cmd).toEqual({ op: "set_mode", mode: "touch" });
    const row = await env.DB.prepare("SELECT platform, active_phone_id FROM rigs WHERE id = ?").bind(rig.rigId).first();
    expect(row).toEqual({ platform: "android", active_phone_id: second.phoneId });
    await ui.next((m) => m.t === "status" && (m.status as RigStatus).phones?.find((p) => p.active)?.id === second.phoneId);
    // The accepted mode shows until the restarted board's hello confirms it.
    await waitFor(async () => (await hub.status()).bridge.mode === "touch");

    // And back: abs_mouse for the iPhone.
    expect((await switchTo(rig.rigId, firstId)).status).toBe(200);
    expect(CmdEnvelope.parse(await bridge.next(isSetMode)).cmd).toEqual({ op: "set_mode", mode: "abs_mouse" });
    expect((await env.DB.prepare("SELECT platform FROM rigs WHERE id = ?").bind(rig.rigId).first())!.platform).toBe("ios");
  });

  it("no set_mode when the board is already in the new phone's mode", async () => {
    const { rig, second, hub, firstId } = await rigWithTwoPhones();
    const bridge = await openBridge(rig.rigId, rig.bridgeToken);
    autoAck(bridge);
    await waitFor(async () => (await hub.status()).bridge.mode === "abs_mouse");
    expect((await switchTo(rig.rigId, firstId)).status).toBe(200); // already active, already abs_mouse
    await sleep(50);
    expect(bridge.all(isSetMode)).toHaveLength(0);
    expect((await switchTo(rig.rigId, second.phoneId)).status).toBe(200);
    await bridge.next(isSetMode);
    expect(bridge.all(isSetMode)).toHaveLength(1);
  });

  it("refused with 409 busy while a run holds the rig; nothing changes", async () => {
    const { rig, second, hub, firstId } = await rigWithTwoPhones();
    const bridge = await openBridge(rig.rigId, rig.bridgeToken);
    autoAck(bridge);
    expect(await hub.claimRun("run_switch_busy")).toBe(true);
    const res = await switchTo(rig.rigId, second.phoneId);
    expect(res.status).toBe(409);
    expect(ApiError.parse(await res.json()).error).toBe("busy");
    expect(hubErrorCode(await rejection(hub.useClicker(second.phoneId)))).toBe("busy");
    await sleep(50);
    expect(bridge.all(isSetMode)).toHaveLength(0);
    expect((await hub.status()).phones!.find((p) => p.active)!.id).toBe(firstId);
    expect((await env.DB.prepare("SELECT active_phone_id FROM rigs WHERE id = ?").bind(rig.rigId).first())!.active_phone_id).toBe(firstId);
    await hub.releaseRun("run_switch_busy");
    expect((await switchTo(rig.rigId, second.phoneId)).status).toBe(200);
  });

  it("unknown phone, another rig's phone, unknown rig → 404; bad body → 400", async () => {
    const { rig } = await rigWithTwoPhones();
    const other = await createRig();
    expect((await switchTo(rig.rigId, "ph_nope")).status).toBe(404);
    expect((await switchTo(rig.rigId, `ph_${other.rigId}`)).status).toBe(404);
    expect((await switchTo("no-such-rig", `ph_${rig.rigId}`)).status).toBe(404);
    expect((await api(`/api/rigs/${rig.rigId}/active-phone`, { method: "POST", body: "{}" })).status).toBe(400);
  });

  it("a phone that never connected can't be made active (its platform is only the default); after its hello it can", async () => {
    const rig = await createRig("android", "board");
    const added = await addPhone(rig.rigId, "iPhone");
    const bridge = await openBridge(rig.rigId, rig.bridgeToken, { mode: "touch" });
    autoAck(bridge);
    const res = await switchTo(rig.rigId, added.phoneId);
    expect(res.status).toBe(400);
    expect(ApiError.parse(await res.json()).detail).toMatch(/hasn't connected yet/);
    await sleep(50);
    expect(bridge.all(isSetMode)).toHaveLength(0);
    const hub = hubFor(env, rig.rigId);
    await openPhone(rig.rigId, added.phoneToken, "ios");
    await waitFor(async () => (await hub.status()).phones!.find((p) => p.id === added.phoneId)!.platform === "ios");
    expect((await switchTo(rig.rigId, added.phoneId)).status).toBe(200);
    expect(CmdEnvelope.parse(await bridge.next(isSetMode)).cmd).toEqual({ op: "set_mode", mode: "abs_mouse" });
  });

  it("bridge offline during the switch: set_mode goes out when it says hello", async () => {
    const { rig, second } = await rigWithTwoPhones();
    expect((await switchTo(rig.rigId, second.phoneId)).status).toBe(200);
    const bridge = await openBridge(rig.rigId, rig.bridgeToken); // hello: abs_mouse, the iQOO needs touch
    autoAck(bridge);
    expect(CmdEnvelope.parse(await bridge.next(isSetMode)).cmd).toEqual({ op: "set_mode", mode: "touch" });
  });
});

describe("bridge hello with the wrong mode", () => {
  it("gets exactly one set_mode per connection; a new connection in the wrong mode gets one more", async () => {
    const rig = await createRig("ios");
    const hub = hubFor(env, rig.rigId);
    const bridge = await openBridge(rig.rigId, rig.bridgeToken, { mode: "touch" });
    // No ack: the board might not answer before restarting; the hub must not resend meanwhile.
    expect(CmdEnvelope.parse(await bridge.next(isSetMode)).cmd).toEqual({ op: "set_mode", mode: "abs_mouse" });
    bridge.send(bridgeHello(rig.rigId, { mode: "touch" }));
    bridge.send(bridgeHello(rig.rigId, { mode: "touch" }));
    await sleep(100);
    expect(bridge.all(isSetMode)).toHaveLength(1);

    const next = await openBridge(rig.rigId, rig.bridgeToken, { mode: "touch" });
    autoAck(next);
    expect(CmdEnvelope.parse(await next.next(isSetMode)).cmd).toEqual({ op: "set_mode", mode: "abs_mouse" });
    next.send(bridgeHello(rig.rigId, { mode: "touch" }));
    await sleep(100);
    expect(next.all(isSetMode)).toHaveLength(1);
    expect((await hub.status()).bridge.online).toBe(true);
  });

  it("a mode set by hand (set_mode command) is not undone when the board reconnects", async () => {
    const rig = await createRig("ios");
    const hub = hubFor(env, rig.rigId);
    const bridge = await openBridge(rig.rigId, rig.bridgeToken);
    autoAck(bridge);
    await waitFor(async () => (await hub.status()).bridge.mode === "abs_mouse");
    expect((await hub.sendCommand({ cmd: { op: "set_mode", mode: "rel_mouse" } })).ok).toBe(true);
    const next = await openBridge(rig.rigId, rig.bridgeToken, { mode: "rel_mouse" });
    autoAck(next);
    await waitFor(async () => (await hub.status()).bridge.mode === "rel_mouse");
    await sleep(100);
    expect(next.all(isSetMode)).toHaveLength(0);
  });

  it("the active phone's hello changing the platform moves the board to that platform's mode", async () => {
    const rig = await createRig("android"); // one-click default; the phone is really an iPhone
    const hub = hubFor(env, rig.rigId);
    const bridge = await openBridge(rig.rigId, rig.bridgeToken, { mode: "touch" });
    autoAck(bridge);
    await waitFor(async () => (await hub.status()).bridge.mode === "touch");
    await openPhone(rig.rigId, rig.phoneToken, "ios");
    expect(CmdEnvelope.parse(await bridge.next(isSetMode)).cmd).toEqual({ op: "set_mode", mode: "abs_mouse" });
    expect((await env.DB.prepare("SELECT platform FROM phones WHERE id = ?").bind(`ph_${rig.rigId}`).first())!.platform).toBe("ios");
  });
});

describe("POST /api/rigs/:rigId/phones", () => {
  it("returns a token and links that open the rig as the new phone", async () => {
    const rig = await createRig("ios", "board");
    const added = await addPhone(rig.rigId);
    expect(added.rigId).toBe(rig.rigId);
    expect(added.phoneId).toMatch(/^ph_/);
    expect(added.phoneToken).not.toBe(rig.phoneToken);
    const link = new URL(added.pairingLink);
    const frag = new URLSearchParams(link.hash.slice(1));
    expect(link.pathname).toBe("/pair");
    expect(frag.get("r")).toBe(rig.rigId);
    expect(frag.get("t")).toBe(added.phoneToken);
    const q = new URL(added.phonePairingUri.replace("phonebridge://pair", "https://x/pair")).searchParams;
    expect([q.get("r"), q.get("t")]).toEqual([rig.rigId, added.phoneToken]);

    // The token from the link authenticates, as this phone.
    expect((await phoneForToken(env, frag.get("t")!))?.id ?? null).toBe(added.phoneId);
    const phone = await openPhone(rig.rigId, frag.get("t")!, "android");
    const hub = hubFor(env, rig.rigId);
    await waitFor(async () => !!(await hub.status()).phones?.find((p) => p.id === added.phoneId)?.online);
    const status = await hub.status();
    expect(status.phones!.map((p) => [p.name, p.active])).toEqual([["board", true], ["Phone 2", false]]);
    expect(status.phone.online).toBe(false); // the active phone (first) isn't connected
    phone.ws.close();
    // /app/* accepts it too.
    const res = await exports.default.fetch(`${BASE}/app/status`,
      { headers: { "X-Rig-Id": rig.rigId, Authorization: `Bearer ${added.phoneToken}` } });
    expect(res.status).toBe(200);
  });

  it("default names are Phone N, unique within the rig; a name can be given", async () => {
    const rig = await createRig("ios", "Phone 3");
    expect((await addPhone(rig.rigId)).phoneId).toBeTruthy(); // 2 phones → "Phone 2"
    const third = await addPhone(rig.rigId); // "Phone 3" is taken by the first phone → "Phone 4"
    const named = await addPhone(rig.rigId, "Work iPhone");
    const names = (await env.DB.prepare("SELECT id, name FROM phones WHERE clicker_id = ? ORDER BY created_at, id").bind(rig.rigId)
      .all<{ id: string; name: string }>()).results;
    expect(names.map((n) => n.name)).toEqual(["Phone 3", "Phone 2", "Phone 4", "Work iPhone"]);
    expect(names.find((n) => n.id === third.phoneId)!.name).toBe("Phone 4");
    expect(names.find((n) => n.id === named.phoneId)!.name).toBe("Work iPhone");
  });

  it("unknown rig → 404; without Access → 401; GET /api/rigs includes the phones", async () => {
    expect((await api("/api/rigs/no-such-rig/phones", { method: "POST" })).status).toBe(404);
    const rig = await createRig("ios", "listed");
    const added = await addPhone(rig.rigId, "Second");
    const anon = await openSocket(`/ws/phone?rig=${rig.rigId}`, { Authorization: `Bearer ${added.phoneToken}` });
    anon.ws.close();
    const list = await (await api("/api/rigs")).json<{ rigs: { id: string; status: RigStatus }[] }>();
    const found = list.rigs.find((r) => r.id === rig.rigId)!;
    expect(found.status.phones!.map((p) => p.name)).toEqual(["listed", "Second"]);
    expect((await exports.default.fetch(`${BASE}/api/rigs/${rig.rigId}/phones`, { method: "POST" })).status).toBe(401);
  });
});

describe("taking the board from a phone or the Mac", () => {
  const appPost = (path: string, rigId: string, token: string) =>
    exports.default.fetch(`${BASE}${path}`, { method: "POST", headers: { "X-Rig-Id": rigId, Authorization: `Bearer ${token}` } });

  it("POST /app/use-board makes the calling phone active and switches the board to its mode", async () => {
    const { rig, second, hub } = await rigWithTwoPhones();
    const bridge = await openBridge(rig.rigId, rig.bridgeToken, { mode: "abs_mouse" });
    autoAck(bridge);
    const res = await appPost("/app/use-board", rig.rigId, second.phoneToken);
    expect(res.status).toBe(200);
    const status = RigStatus.parse(await res.json());
    expect(status.phones!.find((p) => p.active)!.id).toBe(second.phoneId);
    expect(status.you).toBe(second.phoneId);
    expect(CmdEnvelope.parse(await bridge.next(isSetMode)).cmd).toEqual({ op: "set_mode", mode: "touch" });
    expect((await hub.status()).phone.platform).toBe("android");
  });

  it("POST /app/use-board → 409 busy during a run; 401 with a wrong token", async () => {
    const { rig, second, hub } = await rigWithTwoPhones();
    expect(await hub.claimRun("run_use_board")).toBe(true);
    const res = await appPost("/app/use-board", rig.rigId, second.phoneToken);
    expect(res.status).toBe(409);
    expect(ApiError.parse(await res.json()).error).toBe("busy");
    await hub.releaseRun("run_use_board");
    expect((await appPost("/app/use-board", rig.rigId, "wrong")).status).toBe(401);
  });

  it("POST /internal/rigs/:rigId/active-phone switches with the internal token", async () => {
    const { rig, second } = await rigWithTwoPhones();
    const res = await exports.default.fetch(`${BASE}/internal/rigs/${rig.rigId}/active-phone`, {
      method: "POST", body: JSON.stringify({ phoneId: second.phoneId }),
      headers: { Authorization: `Bearer ${env.INTERNAL_TOKEN}`, "Content-Type": "application/json" } });
    expect(res.status).toBe(200);
    expect(RigStatus.parse(await res.json()).phones!.find((p) => p.active)!.id).toBe(second.phoneId);
  });

  it("POST /internal/rigs/:rigId/active-phone is refused with 409 busy during a run, like its /api twin", async () => {
    const { rig, second, hub, firstId } = await rigWithTwoPhones();
    expect(await hub.claimRun("run_internal_switch_busy")).toBe(true);
    const res = await exports.default.fetch(`${BASE}/internal/rigs/${rig.rigId}/active-phone`, {
      method: "POST", body: JSON.stringify({ phoneId: second.phoneId }),
      headers: { Authorization: `Bearer ${env.INTERNAL_TOKEN}`, "Content-Type": "application/json" } });
    expect(res.status).toBe(409);
    expect(ApiError.parse(await res.json())).toEqual({ error: "busy", detail: "A task is using this Phonepilot Keyboard. Stop it or wait for it to finish." });
    expect((await hub.status()).phones!.find((p) => p.active)!.id).toBe(firstId);
    await hub.releaseRun("run_internal_switch_busy");
  });
});
