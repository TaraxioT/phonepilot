// Phones first: phone identity and token lookup, hub resolution, moves (4005), setup progress, the attach state
// machine, /api/phones*, /api/clickers, /app/*, and the /internal mirrors.
import { env, exports } from "cloudflare:workers";
import {
  ApiError, AppBridgeTokenResponse, AppNewClickerResponse, ClickerListResponse, CreatePhoneResponse, DeviceAck, hubErrorCode,
  PhoneListResponse, PhoneSummary, RigStatus, SnapshotResponse,
} from "@phonepilot/contracts";
import helloV036 from "@phonepilot/contracts/fixtures/BridgeHello.v036.json";
import helloV037 from "@phonepilot/contracts/fixtures/BridgeHello.v037.json";
import { describe, expect, it } from "vitest";
import { phoneForToken, sha256Hex } from "../../src/auth.js";
import { getClicker, getPhone, insertRun, newRunId } from "../../src/db.js";
import { hubFor } from "../../src/hub/client.js";
import { autoAck, bridgeHello, openBridge, openSocket, sleep } from "../hub/sockets.js";
import { api, BASE, createRig, internal } from "../routes/helpers.js";
import {
  addClicker, addPhone, apiPost, app, appPost, attach, isCmd, linkedPhone, phoneSocket, phoneUi, rejection, summary, waitFor,
} from "./helpers.js";

const status = async (res: Response): Promise<RigStatus> => {
  expect(res.status, await res.clone().text()).toBe(200);
  return RigStatus.parse(await res.json());
};
async function expectError(res: Response, httpStatus: number, code: string, detail?: RegExp | string): Promise<void> {
  expect(res.status, await res.clone().text()).toBe(httpStatus);
  const body = ApiError.parse(await res.json());
  expect(body.error).toBe(code);
  if (typeof detail === "string") expect(body.detail).toBe(detail);
  else if (detail) expect(body.detail).toMatch(detail);
}
const NEEDS = "Attach a Phonepilot Keyboard so the AI can work on this phone.";

describe("Add phone (POST /api/phones)", () => {
  it("returns the phone's id, its token once, and the new pairing links; only the hash is stored", async () => {
    const p = await addPhone("Work Pixel");
    expect(p.phoneId).toMatch(/^ph_/);
    expect(p.pairingLink).toBe(`${BASE}/pair#p=${encodeURIComponent(p.phoneId)}&t=${encodeURIComponent(p.phoneToken)}`);
    const q = new URL(p.phonePairingUri.replace("phonebridge://pair", "https://x/pair")).searchParams;
    expect([q.get("u"), q.get("p"), q.get("t")]).toEqual([BASE, p.phoneId, p.phoneToken]);
    const row = await env.DB.prepare("SELECT * FROM phones WHERE id = ?").bind(p.phoneId).first<Record<string, unknown>>();
    expect(row).toMatchObject({ name: "Work Pixel", platform: "android", clicker_id: null, attach_state: null, setup_json: "{}" });
    expect(row!.token_hash).toBe(await sha256Hex(p.phoneToken));
    expect(JSON.stringify(row)).not.toContain(p.phoneToken);
  });

  it("default names are Phone N (N = phones + 1, bumped past taken names); bad bodies → 400; no Access → 401", async () => {
    const n = (await env.DB.prepare("SELECT COUNT(*) AS c FROM phones").first<{ c: number }>())!.c;
    await addPhone(`Phone ${n + 2}`);
    const p = await addPhone();
    expect((await getPhone(env.DB, p.phoneId))!.name).toBe(`Phone ${n + 3}`);
    expect((await api("/api/phones", { method: "POST", body: JSON.stringify({ name: "" }) })).status).toBe(400);
    expect((await api("/api/phones", { method: "POST", body: "{nope" })).status).toBe(400);
    expect((await exports.default.fetch(`${BASE}/api/phones`, { method: "POST" })).status).toBe(401);
    expect((await exports.default.fetch(`${BASE}/api/phones`)).status).toBe(401);
  });

  it("GET /api/phones lists every phone oldest first; GET one; PATCH renames; unknown → 404", async () => {
    const a = await addPhone("First");
    const b = await addPhone("Second");
    const list = PhoneListResponse.parse(await (await api("/api/phones")).json());
    const ids = list.phones.map((p) => p.id);
    expect(ids.indexOf(a.phoneId)).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf(a.phoneId)).toBeLessThan(ids.indexOf(b.phoneId));
    const created = list.phones.map((p) => p.createdAt);
    expect([...created].sort((x, y) => x - y)).toEqual(created);

    expect(await summary(a.phoneId)).toMatchObject({ id: a.phoneId, name: "First", platform: "android", online: false, hubId: `phone:${a.phoneId}`,
      setup: {}, onboarding: true, clicker: { state: "none", online: false, connected: false }, activeRunId: null, paused: false, lastActivity: null });

    const ui = await phoneUi(a.phoneId);
    await ui.next((m) => m.t === "status");
    const renamed = await api(`/api/phones/${a.phoneId}`, { method: "PATCH", body: JSON.stringify({ name: "Kitchen" }) });
    expect(PhoneSummary.parse(await renamed.json()).name).toBe("Kitchen");
    await ui.next((m) => m.t === "status" && (m.status as RigStatus).phones?.[0]?.name === "Kitchen");
    expect((await api(`/api/phones/${a.phoneId}`, { method: "PATCH", body: JSON.stringify({ name: "" }) })).status).toBe(400);
    expect((await api("/api/phones/ph_nope")).status).toBe(404);
    expect((await api("/api/phones/ph_nope", { method: "PATCH", body: JSON.stringify({ name: "x" }) })).status).toBe(404);
    ui.ws.close();
  });
});

describe("phone token → phone → hub", () => {
  it("the token is looked up by its hash; /app/status works on a phone-only hub with you set and no Clicker", async () => {
    const p = await addPhone("Solo");
    expect((await phoneForToken(env, p.phoneToken))?.id).toBe(p.phoneId);
    expect(await phoneForToken(env, "nope")).toBeNull();
    const st = await status(await app("/app/status", p.phoneToken));
    expect(st).toMatchObject({ rigId: `phone:${p.phoneId}`, you: p.phoneId, clicker: null, activeRunId: null,
      bridge: { online: false, bleConnected: false } });
    expect(st.phones).toMatchObject([{ id: p.phoneId, name: "Solo", active: false, attach: null, clickerConnected: false }]);
    // The first authenticated request records `linked`.
    await waitFor(async () => (await summary(p.phoneId)).setup.linked?.state === "done");
    expect((await getPhone(env.DB, p.phoneId))!.lastSeen).not.toBeNull();
  });

  it("/ws/phone ignores ?rig= and lands on the phone's own hub; screen frames work there; commands fail bridge_offline", async () => {
    const p = await addPhone();
    const other = await createRig("android");
    const s = await openSocket(`/ws/phone?rig=${other.rigId}`, { Authorization: `Bearer ${p.phoneToken}` });
    s.send({ t: "hello", role: "phone", platform: "ios", appVer: "1", osVer: "18", screen: { w: 10, h: 20 },
      caps: { ocr: false, a11y: false, findPointer: false, clipboard: false } });
    s.ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data)) as { t: string; id: string };
      if (m.t === "frame_req") s.send({ t: "frame", id: m.id, w: 10, h: 20, ts: Date.now(), jpegB64: btoa("jpeg"), ocr: [] });
    });
    const hub = hubFor(env, `phone:${p.phoneId}`);
    await waitFor(async () => (await hub.status()).phone.online);
    expect((await hubFor(env, other.rigId).status()).phones!.some((x) => x.id === p.phoneId)).toBe(false);
    // Its hello set the platform in D1.
    await waitFor(async () => (await getPhone(env.DB, p.phoneId))!.platform === "ios");
    const snap = await apiPost(`/api/phones/${p.phoneId}/snapshot`);
    expect(snap.status).toBe(200);
    expect(SnapshotResponse.parse(await snap.json()).frame.w).toBe(10);
    expect(hubErrorCode(await rejection(hub.sendCommand({ cmd: { op: "consumer", usage: "HOME" } })))).toBe("bridge_offline");
    const cmd = await apiPost(`/api/phones/${p.phoneId}/command`, { cmd: { op: "consumer", usage: "HOME" } });
    await expectError(cmd, 409, "needs_clicker", NEEDS);
    s.ws.close();
  });

  it("refuses a missing or unknown token (401) and the bridge token; checks auth before routing", async () => {
    const rig = await createRig();
    await expectError(await app("/app/status", null), 401, "unauthorized");
    await expectError(await app("/app/status", "nope"), 401, "unauthorized");
    await expectError(await app("/app/status", rig.bridgeToken), 401, "unauthorized");
    await expectError(await app("/app/nope", null), 401, "unauthorized");
    await expectError(await app("/app/nope", rig.phoneToken), 404, "not_found");
    await expect(openSocket("/ws/phone", { Authorization: "Bearer nope" })).rejects.toThrow(/401/);
  });
});

describe("attach / move / detach (4005) and the attach state machine", () => {
  it("attach from the computer: pending, served by the Clicker, sockets on the old hub close with 4005; reconnecting lands on the Clicker", async () => {
    const p = await addPhone("Pixel");
    const phone = await phoneSocket(p.phoneToken, "android");
    await waitFor(async () => (await summary(p.phoneId)).online);
    const ui = await phoneUi(p.phoneId);
    expect(((await ui.next((m) => m.t === "status")).status as RigStatus).rigId).toBe(`phone:${p.phoneId}`);
    const legacyUi = await openSocket(`/api/rigs/${encodeURIComponent(`phone:${p.phoneId}`)}/ws`, {}).catch(() => null);
    expect(legacyUi).toBeNull(); // no Access → refused

    const c = await addClicker();
    const bridge = await openBridge(c.clickerId, c.bridgeToken, { mode: "touch", bleConnected: false });
    autoAck(bridge);
    await waitFor(async () => (await hubFor(env, c.clickerId).status()).bridge.online);

    const s = await attach(p.phoneId, c.clickerId);
    expect(s).toMatchObject({ hubId: c.clickerId, onboarding: false,
      clicker: { state: "pending", id: c.clickerId, online: true, connected: false } });
    expect(await phone.closed).toMatchObject({ code: 4005 });
    expect(await ui.closed).toMatchObject({ code: 4005 });
    expect((await getClicker(env.DB, c.clickerId))!.activePhoneId).toBe(p.phoneId);

    const again = await phoneSocket(p.phoneToken, "android");
    const hub = hubFor(env, c.clickerId);
    await waitFor(async () => !!(await hub.status()).phones?.find((x) => x.id === p.phoneId)?.online);
    const ui2 = await phoneUi(p.phoneId);
    const st = (await ui2.next((m) => m.t === "status")).status as RigStatus;
    expect(st.rigId).toBe(c.clickerId);
    expect(st.phones!.find((x) => x.id === p.phoneId)).toMatchObject({ active: true, attach: "pending" });
    expect(st.clicker).toMatchObject({ id: c.clickerId, name: "Phonepilot Keyboard EEFF", fw: "0.2.0", features: { selectPhone: false, ui: false, iosAttach: false } });

    // Bluetooth connects in the phone's mode → attached (and pushed live).
    bridge.send({ t: "evt", kind: "ble_connected" });
    await ui2.next((m) => m.t === "status" && (m.status as RigStatus).phones?.find((x) => x.id === p.phoneId)?.attach === "attached");
    expect((await summary(p.phoneId)).clicker).toMatchObject({ state: "here", connected: true });
    expect(bridge.all(isCmd("set_mode"))).toHaveLength(0); // android phone, touch Clicker: nothing to switch
    again.ws.close(); ui2.ws.close(); bridge.ws.close();
  });

  it("setup progress clicker_connected done finishes a pending attach; so does phone_claimed", async () => {
    const c = await addClicker();
    const a = await addPhone();
    await attach(a.phoneId, c.clickerId);
    expect((await getPhone(env.DB, a.phoneId))!.attachState).toBe("pending");
    expect((await appPost("/app/setup-progress", a.phoneToken, { step: "clicker_connected", state: "done" })).status).toBe(204);
    expect((await getPhone(env.DB, a.phoneId))!.attachState).toBe("attached");
    expect((await summary(a.phoneId)).setup.clicker_connected).toMatchObject({ state: "done", at: expect.any(Number) });

    const b = await addPhone();
    await attach(b.phoneId, c.clickerId);
    const bridge = await openBridge(c.clickerId, c.bridgeToken, { fw: "0.3.0", mode: "touch", bleConnected: false });
    autoAck(bridge);
    bridge.send({ t: "evt", kind: "phone_claimed", detail: a.phoneId }); // already attached: no change
    bridge.send({ t: "evt", kind: "phone_claimed", detail: b.phoneId });
    await waitFor(async () => (await getPhone(env.DB, b.phoneId))!.attachState === "attached");
    bridge.ws.close();
  });

  it("detach: no Clicker any more, sockets move with 4005, the Clicker serves none ('not attached')", async () => {
    const c = await addClicker();
    const p = await linkedPhone(c.clickerId, "android");
    const ui = await phoneUi(p.phoneId);
    await ui.next((m) => m.t === "status");
    const res = await apiPost(`/api/phones/${p.phoneId}/detach`);
    expect(res.status).toBe(200);
    expect(PhoneSummary.parse(await res.json())).toMatchObject({ hubId: `phone:${p.phoneId}`, clicker: { state: "none" }, onboarding: true });
    expect(await p.socket.closed).toMatchObject({ code: 4005 });
    expect(await ui.closed).toMatchObject({ code: 4005 });
    expect((await getClicker(env.DB, c.clickerId))!.activePhoneId).toBeNull();
    const clickers = ClickerListResponse.parse(await (await api("/api/clickers")).json());
    expect(clickers.clickers.find((x) => x.id === c.clickerId)).toMatchObject({ activePhoneId: null, phoneIds: [] });
    // Detaching again is harmless.
    expect((await apiPost(`/api/phones/${p.phoneId}/detach`)).status).toBe(200);
  });

  it("moving between two Clickers closes the old hub's sockets and serves the phone on the new one", async () => {
    const c1 = await addClicker();
    const c2 = await addClicker();
    const p = await linkedPhone(c1.clickerId, "android");
    await attach(p.phoneId, c2.clickerId);
    expect(await p.socket.closed).toMatchObject({ code: 4005 });
    expect((await getClicker(env.DB, c1.clickerId))!.activePhoneId).toBeNull();
    expect((await getClicker(env.DB, c2.clickerId))!.activePhoneId).toBe(p.phoneId);
    expect((await hubFor(env, c1.clickerId).status()).phones).toEqual([]);
  });

  it("attach: unknown phone or Clicker → 404; busy (409) while a run holds the target Clicker", async () => {
    const c = await addClicker();
    const p = await addPhone();
    expect((await apiPost(`/api/phones/${p.phoneId}/attach`, { clickerId: "nope" })).status).toBe(404);
    expect((await apiPost(`/api/phones/${p.phoneId}/attach`, { clickerId: `phone:${p.phoneId}` })).status).toBe(404);
    expect((await apiPost("/api/phones/ph_nope/attach", { clickerId: c.clickerId })).status).toBe(404);
    expect((await apiPost(`/api/phones/${p.phoneId}/attach`, {})).status).toBe(400);
    expect(await hubFor(env, c.clickerId).claimRun("run_attach_busy")).toBe(true);
    await expectError(await apiPost(`/api/phones/${p.phoneId}/attach`, { clickerId: c.clickerId }), 409, "busy");
    expect((await getPhone(env.DB, p.phoneId))!.clickerId).toBeNull();
    await hubFor(env, c.clickerId).releaseRun("run_attach_busy");
  });
});

describe("DELETE /api/phones/:id", () => {
  it("deletes the phone: 204, its socket closes 4004, its token is refused, the Clicker serves none, runs keep the name", async () => {
    const c = await addClicker();
    const p = await linkedPhone(c.clickerId, "android", "Doomed");
    await insertRun(env.DB, { id: newRunId(), rigId: c.clickerId, kind: "agent", status: "succeeded", prompt: "x", recipeId: null,
      recipeVersion: null, summary: null, startedAt: Date.now(), endedAt: Date.now(), phoneId: p.phoneId, phoneName: "Doomed" });
    const res = await api(`/api/phones/${p.phoneId}`, { method: "DELETE" });
    expect(res.status).toBe(204);
    expect(await p.socket.closed).toMatchObject({ code: 4004 });
    await expectError(await app("/app/status", p.phoneToken), 401, "unauthorized");
    expect((await api(`/api/phones/${p.phoneId}`)).status).toBe(404);
    expect((await getClicker(env.DB, c.clickerId))!.activePhoneId).toBeNull();
    const runs = (await (await api(`/api/runs?phoneId=${p.phoneId}`)).json()) as { runs: { phoneName: string }[] };
    expect(runs.runs.map((r) => r.phoneName)).toEqual(["Doomed"]);
    expect((await api(`/api/phones/${p.phoneId}`, { method: "DELETE" })).status).toBe(404);
  });

  it("409 busy during its run; another phone of the same Clicker can still be deleted", async () => {
    const c = await addClicker();
    const a = await linkedPhone(c.clickerId, "android");
    const b = await linkedPhone(c.clickerId, "ios");
    // b was attached last, so it is served; a run on it blocks deleting b, not a.
    expect(await hubFor(env, c.clickerId).claimRun("run_delete_busy")).toBe(true);
    await expectError(await api(`/api/phones/${b.phoneId}`, { method: "DELETE" }), 409, "busy");
    expect((await api(`/api/phones/${a.phoneId}`, { method: "DELETE" })).status).toBe(204);
    await hubFor(env, c.clickerId).releaseRun("run_delete_busy");
  });
});

describe("setup progress (POST /app/setup-progress)", () => {
  it("stores the latest report per step on the phone and pushes it live; bad bodies → 400", async () => {
    const p = await addPhone();
    const ui = await phoneUi(p.phoneId);
    await ui.next((m) => m.t === "status");
    expect((await appPost("/app/setup-progress", p.phoneToken, { step: "screen", state: "active" })).status).toBe(204);
    expect((await appPost("/app/setup-progress", p.phoneToken, { step: "screen", state: "done", detail: "broadcasting" })).status).toBe(204);
    const pushed = await ui.next((m) => m.t === "status" && (m.status as RigStatus).phones?.[0]?.setup?.screen?.state === "done");
    expect((pushed.status as RigStatus).phones![0]!.setup!.screen).toEqual({ state: "done", detail: "broadcasting", at: expect.any(Number) });
    const st = await status(await app("/app/status", p.phoneToken));
    expect(Object.keys(st.phones![0]!.setup!).sort()).toEqual(["linked", "screen"]);
    expect((await summary(p.phoneId)).setup.linked?.state).toBe("done");

    expect((await appPost("/app/setup-progress", p.phoneToken, { step: "nope", state: "done" })).status).toBe(400);
    expect((await appPost("/app/setup-progress", p.phoneToken, { step: "ready", state: "maybe" })).status).toBe(400);
    expect((await appPost("/app/setup-progress", p.phoneToken, { step: "ready", state: "done", detail: "x".repeat(201) })).status).toBe(400);
    expect((await appPost("/app/setup-progress", "nope", { step: "ready", state: "done" })).status).toBe(401);

    // ready ends onboarding even without a Clicker.
    expect((await appPost("/app/setup-progress", p.phoneToken, { step: "ready", state: "done" })).status).toBe(204);
    expect((await summary(p.phoneId)).onboarding).toBe(false);
    ui.ws.close();
  });
});

describe("/app/* attach, Clickers, Use it here, detach, test tap", () => {
  it("POST /app/attach attaches an existing Clicker and answers with its RigStatus (you set); 404 for an unknown one", async () => {
    const c = await addClicker();
    const p = await addPhone();
    const st = await status(await appPost("/app/attach", p.phoneToken, { clickerId: c.clickerId }));
    expect(st).toMatchObject({ rigId: c.clickerId, you: p.phoneId, clicker: { id: c.clickerId } });
    expect(st.phones!.find((x) => x.id === p.phoneId)).toMatchObject({ active: true, attach: "pending" });
    await expectError(await appPost("/app/attach", p.phoneToken, { clickerId: "nope" }), 404, "not_found");
    expect((await appPost("/app/attach", p.phoneToken, {})).status).toBe(400);
  });

  it("POST /app/clickers creates a Clicker attached to the phone; its bridge token opens /ws/bridge", async () => {
    const p = await linkedPhone(null, "ios");
    const res = await appPost("/app/clickers", p.phoneToken);
    expect(res.status).toBe(201);
    const created = AppNewClickerResponse.parse(await res.json());
    expect(created.origin).toBe(BASE);
    expect(await p.socket.closed).toMatchObject({ code: 4005 }); // it moved from its own hub to the Clicker's
    const row = await env.DB.prepare("SELECT platform, active_phone_id, bridge_token_hash FROM rigs WHERE id = ?").bind(created.clickerId).first();
    expect(row).toEqual({ platform: "ios", active_phone_id: p.phoneId, bridge_token_hash: await sha256Hex(created.bridgeToken) });
    expect(await getPhone(env.DB, p.phoneId)).toMatchObject({ clickerId: created.clickerId, attachState: "pending" });
    const bridge = await openBridge(created.clickerId, created.bridgeToken, { mode: "abs_mouse", bleConnected: false });
    await waitFor(async () => (await summary(p.phoneId)).clicker.online);
    expect((await summary(p.phoneId)).clicker).toMatchObject({ state: "pending", id: created.clickerId, updateTo: "0.3.0" });
    bridge.ws.close();
  });

  it("POST /app/bridge-token rotates the attached Clicker's token; needs_clicker without one", async () => {
    const p = await addPhone();
    await expectError(await appPost("/app/bridge-token", p.phoneToken), 409, "needs_clicker", NEEDS);
    const c = await addClicker();
    await attach(p.phoneId, c.clickerId);
    const bridge = await openBridge(c.clickerId, c.bridgeToken);
    const res = await appPost("/app/bridge-token", p.phoneToken);
    expect(res.status).toBe(200);
    const { bridgeToken } = AppBridgeTokenResponse.parse(await res.json());
    expect(await bridge.closed).toMatchObject({ code: 4001 });
    await expect(openSocket(`/ws/bridge?rig=${c.clickerId}`, { Authorization: `Bearer ${c.bridgeToken}` })).rejects.toThrow(/401/);
    (await openBridge(c.clickerId, bridgeToken)).ws.close();
  });

  it("POST /app/use-clicker (and the use-board alias) serves the calling phone; detach returns its own hub", async () => {
    const c = await addClicker();
    const a = await linkedPhone(c.clickerId, "android");
    const b = await linkedPhone(c.clickerId, "ios");
    const bridge = await openBridge(c.clickerId, c.bridgeToken, { mode: "abs_mouse" });
    autoAck(bridge);
    const st = await status(await appPost("/app/use-clicker", a.phoneToken));
    expect(st.you).toBe(a.phoneId);
    expect(st.phones!.find((x) => x.active)!.id).toBe(a.phoneId);
    expect((await bridge.next(isCmd("set_mode"))).cmd).toEqual({ op: "set_mode", mode: "touch" });
    const back = await status(await appPost("/app/use-board", b.phoneToken));
    expect(back.phones!.find((x) => x.active)!.id).toBe(b.phoneId);
    const detached = await status(await appPost("/app/detach", b.phoneToken));
    expect(detached).toMatchObject({ rigId: `phone:${b.phoneId}`, you: b.phoneId, clicker: null });
    await expectError(await appPost("/app/use-clicker", b.phoneToken), 409, "needs_clicker", NEEDS);
    bridge.ws.close();
  });

  it("POST /app/test-tap taps through the Clicker serving the phone; needs_clicker without one or when it serves another phone", async () => {
    const solo = await addPhone();
    await expectError(await appPost("/app/test-tap", solo.phoneToken, { x: 0.5, y: 0.5 }), 409, "needs_clicker", NEEDS);
    const c = await addClicker();
    const a = await linkedPhone(c.clickerId, "android");
    const b = await linkedPhone(c.clickerId, "android");
    const bridge = await openBridge(c.clickerId, c.bridgeToken, { mode: "touch" });
    autoAck(bridge);
    await expectError(await appPost("/app/test-tap", a.phoneToken, { x: 0.5, y: 0.5 }), 409, "needs_clicker", /Use it here/);
    const res = await appPost("/app/test-tap", b.phoneToken, { x: 0.25, y: 0.75 });
    expect(res.status).toBe(200);
    expect(DeviceAck.parse(await res.json()).ok).toBe(true);
    expect((await bridge.next(isCmd("tap"))).cmd).toMatchObject({ op: "tap", x: 0.25, y: 0.75 });
    bridge.ws.close();
  });
});

describe("PhoneSummary and ClickerSummary", () => {
  it("here / elsewhere (onPhone) / pending, updateTo on old firmware, lastActivity from the newest run", async () => {
    const c = await addClicker();
    const a = await linkedPhone(c.clickerId, "android", "iQOO");
    const b = await linkedPhone(c.clickerId, "android", "Pixel");
    await appPost("/app/setup-progress", a.phoneToken, { step: "clicker_connected", state: "done" });
    await appPost("/app/setup-progress", b.phoneToken, { step: "clicker_connected", state: "done" });
    const bridge = await openBridge(c.clickerId, c.bridgeToken, { mode: "touch", bleConnected: true });
    autoAck(bridge);
    await waitFor(async () => (await summary(b.phoneId)).clicker.connected);

    const sa = await summary(a.phoneId);
    expect(sa.clicker).toMatchObject({ state: "elsewhere", onPhone: { id: b.phoneId, name: "Pixel" }, online: true, connected: false,
      fw: "0.2.0", updateTo: "0.3.0" });
    expect((await summary(b.phoneId)).clicker).toMatchObject({ state: "here", connected: true });
    expect((await summary(b.phoneId)).clicker.updateTo).toBeUndefined();

    // fw 0.3.0: same-kind switching works, so no update is suggested.
    bridge.send(bridgeHello(c.clickerId, { fw: "0.3.0", mode: "touch", activePhone: b.phoneId }));
    await waitFor(async () => (await summary(a.phoneId)).clicker.fw === "0.3.0");
    expect((await summary(a.phoneId)).clicker.updateTo).toBeUndefined();

    const t = Date.now();
    await insertRun(env.DB, { id: newRunId(), rigId: c.clickerId, kind: "agent", status: "succeeded", prompt: "older", recipeId: null,
      recipeVersion: null, summary: null, startedAt: t - 1000, endedAt: t, phoneId: a.phoneId, phoneName: "iQOO" });
    const newest = newRunId();
    await insertRun(env.DB, { id: newest, rigId: c.clickerId, kind: "agent", status: "failed", prompt: "Text Mum", recipeId: null,
      recipeVersion: null, summary: "no signal", startedAt: t, endedAt: t, phoneId: a.phoneId, phoneName: "iQOO" });
    expect((await summary(a.phoneId)).lastActivity).toEqual({ runId: newest, text: "Text Mum", status: "failed", at: t });
    expect((await summary(b.phoneId)).lastActivity).toBeNull();

    const clickers = ClickerListResponse.parse(await (await api("/api/clickers")).json());
    expect(clickers.clickers.find((x) => x.id === c.clickerId)).toMatchObject({ online: true, fw: "0.3.0", mode: "touch", bleConnected: true,
      activePhoneId: b.phoneId, phoneIds: [a.phoneId, b.phoneId], features: { selectPhone: true, ui: true, iosAttach: true } });
    expect((await exports.default.fetch(`${BASE}/api/clickers`)).status).toBe(401);
    bridge.ws.close();
  });

  it("a hello's name, fw and hw are stored on the Clicker", async () => {
    const c = await addClicker();
    const hw = { screen: { sda: 41, scl: 42, addr: 60, w: 72, h: 40 }, led: "none" as const };
    const bridge = await openBridge(c.clickerId, c.bridgeToken, { fw: "0.3.0", name: "Clicker-F429", hw, mode: "touch" });
    autoAck(bridge);
    await waitFor(async () => (await getClicker(env.DB, c.clickerId))!.fw === "0.3.0");
    expect(await getClicker(env.DB, c.clickerId)).toMatchObject({ clickerName: "Phonepilot Keyboard F429", fw: "0.3.0", hw });
    bridge.ws.close();
    await waitFor(async () => !(await hubFor(env, c.clickerId).status()).bridge.online);
    const list = ClickerListResponse.parse(await (await api("/api/clickers")).json());
    expect(list.clickers.find((x) => x.id === c.clickerId)).toMatchObject({ name: "Phonepilot Keyboard F429", online: false, fw: "0.3.0", hw });
  });
  it("a 0.3.7 hello's name (Phonepilot Keyboard XXXX) is stored as the same display name", async () => {
    const c = await addClicker();
    const { name, fw, hw, mode } = helloV037;
    const bridge = await openBridge(c.clickerId, c.bridgeToken, { fw, name, hw, mode });
    autoAck(bridge);
    await waitFor(async () => (await getClicker(env.DB, c.clickerId))!.fw === "0.3.7");
    expect(await getClicker(env.DB, c.clickerId)).toMatchObject({ clickerName: "Phonepilot Keyboard F429", fw: "0.3.7", hw });
    bridge.ws.close();
  });
  it("a 0.3.6 hello's name (Tappet Keyboard XXXX) is stored as Phonepilot Keyboard XXXX", async () => {
    const c = await addClicker();
    const { name, fw, hw, mode } = helloV036;
    expect(name).toBe("Tappet Keyboard F429");
    const bridge = await openBridge(c.clickerId, c.bridgeToken, { fw, name, hw, mode });
    autoAck(bridge);
    await waitFor(async () => (await getClicker(env.DB, c.clickerId))!.fw === "0.3.6");
    expect(await getClicker(env.DB, c.clickerId)).toMatchObject({ clickerName: "Phonepilot Keyboard F429", fw: "0.3.6", hw });
    bridge.ws.close();
  });
});

describe("POST /api/phones/:id/snapshot on a Clicker hub", () => {
  it("captures that phone's own screen, also when the Clicker serves another phone", async () => {
    const c = await addClicker();
    const a = await linkedPhone(c.clickerId, "android", "iQOO");
    const b = await linkedPhone(c.clickerId, "android", "Pixel"); // served
    for (const [sock, w] of [[a.socket, 111], [b.socket, 222]] as const) {
      sock.ws.addEventListener("message", (e) => {
        const m = JSON.parse(String(e.data)) as { t: string; id: string };
        if (m.t === "frame_req") sock.send({ t: "frame", id: m.id, w, h: 20, ts: Date.now(), jpegB64: btoa("jpeg"), ocr: [] });
      });
    }
    const res = await apiPost(`/api/phones/${a.phoneId}/snapshot`);
    expect(res.status).toBe(200);
    expect(SnapshotResponse.parse(await res.json()).frame.w).toBe(111);
    expect(b.socket.all((m) => m.t === "frame_req")).toHaveLength(0);
    // The hub's own frames (what a run sees) still come from the served phone.
    expect((await hubFor(env, c.clickerId).getFrame({ settleMs: 0 })).w).toBe(222);
  });
});

describe("/internal phone mirrors (INTERNAL_TOKEN)", () => {
  it("create, get, attach, use-clicker, detach, clickers, delete", async () => {
    expect((await exports.default.fetch(`${BASE}/internal/phones`, { method: "POST" })).status).toBe(401);
    const created = await internal("/internal/phones", { method: "POST", body: JSON.stringify({ name: "Smoke" }) });
    expect(created.status).toBe(201);
    const p = CreatePhoneResponse.parse(await created.json());
    expect(p.pairingLink).toContain(`/pair#p=${p.phoneId}&t=`);
    expect(PhoneSummary.parse(await (await internal(`/internal/phones/${p.phoneId}`)).json())).toMatchObject({ name: "Smoke", clicker: { state: "none" } });

    const c = await addClicker();
    const list = ClickerListResponse.parse(await (await internal("/internal/clickers")).json());
    expect(list.clickers.some((x) => x.id === c.clickerId)).toBe(true);
    const attached = await internal(`/internal/phones/${p.phoneId}/attach`, { method: "POST", body: JSON.stringify({ clickerId: c.clickerId }) });
    expect(PhoneSummary.parse(await attached.json()).clicker.state).toBe("pending");
    const used = await internal(`/internal/phones/${p.phoneId}/use-clicker`, { method: "POST" });
    expect(used.status).toBe(200);
    const detached = await internal(`/internal/phones/${p.phoneId}/detach`, { method: "POST" });
    expect(PhoneSummary.parse(await detached.json()).clicker.state).toBe("none");
    expect((await internal(`/internal/phones/${p.phoneId}`, { method: "DELETE" })).status).toBe(204);
    expect((await internal(`/internal/phones/${p.phoneId}`)).status).toBe(404);
    expect((await app("/app/status", p.phoneToken)).status).toBe(401);
    await sleep(0);
  });
});
