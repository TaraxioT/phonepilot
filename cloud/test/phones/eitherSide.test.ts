// "Either side" (contracts/src/setup.ts WEB_SETUP_ROUTES, 2026-11-25): the website's twins of the phone's setup routes,
// the new-Clicker reuse rule shared by /app/clickers and its twin, and "skipped never undoes done" for the Clicker
// network steps.
import { env } from "cloudflare:workers";
import { ApiError, AppBridgeTokenResponse, AppNewClickerResponse, RigStatus } from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../../src/auth.js";
import { getClicker, getPhone } from "../../src/db.js";
import { hubFor } from "../../src/hub/client.js";
import { openBridge, openSocket } from "../hub/sockets.js";
import { BASE, createRig, internal } from "../routes/helpers.js";
import { addClicker, addPhone, apiPost, appPost, attach, linkedPhone, phoneUi, summary, waitFor } from "./helpers.js";

async function expectError(res: Response, httpStatus: number, code: string, detail?: string): Promise<void> {
  expect(res.status, await res.clone().text()).toBe(httpStatus);
  const body = ApiError.parse(await res.json());
  expect(body.error).toBe(code);
  if (detail !== undefined) expect(body.detail).toBe(detail);
}
const NEEDS = "Attach a Phonepilot Keyboard so the AI can work on this phone.";

async function created(res: Response): Promise<AppNewClickerResponse> {
  expect(res.status, await res.clone().text()).toBe(201);
  return AppNewClickerResponse.parse(await res.json());
}
const webNewClicker = async (phoneId: string) => created(await apiPost(`/api/phones/${phoneId}/clickers`));
const appNewClicker = async (token: string) => created(await appPost("/app/clickers", token));
const rigsServing = async (phoneId: string) =>
  (await env.DB.prepare("SELECT COUNT(*) AS n FROM rigs WHERE active_phone_id = ?").bind(phoneId).first<{ n: number }>())!.n;
const bridgeHash = async (clickerId: string) =>
  (await env.DB.prepare("SELECT bridge_token_hash AS h FROM rigs WHERE id = ?").bind(clickerId).first<{ h: string }>())!.h;

describe("POST /api/phones/:phoneId/clickers (website twin of /app/clickers)", () => {
  it("creates a Clicker attached to the phone (pending, served); its token opens /ws/bridge; origin is the request's", async () => {
    const p = await addPhone();
    const c = await webNewClicker(p.phoneId);
    expect(c.origin).toBe(BASE);
    const row = await env.DB.prepare("SELECT platform, active_phone_id, bridge_token_hash FROM rigs WHERE id = ?").bind(c.clickerId).first();
    expect(row).toEqual({ platform: "android", active_phone_id: p.phoneId, bridge_token_hash: await sha256Hex(c.bridgeToken) });
    expect(await getPhone(env.DB, p.phoneId)).toMatchObject({ clickerId: c.clickerId, attachState: "pending" });
    expect((await summary(p.phoneId)).clicker).toMatchObject({ state: "pending", id: c.clickerId });
    (await openBridge(c.clickerId, c.bridgeToken)).ws.close();
  });

  it("unknown phone → 404; busy (409) while a run on this phone holds its Clicker", async () => {
    await expectError(await apiPost("/api/phones/ph_nope/clickers"), 404, "not_found");
    const p = await addPhone();
    const c = await webNewClicker(p.phoneId);
    expect(await hubFor(env, c.clickerId).claimRun("run_web_clickers_busy")).toBe(true);
    await expectError(await apiPost(`/api/phones/${p.phoneId}/clickers`), 409, "busy");
    await expectError(await appPost("/app/clickers", p.phoneToken), 409, "busy");
    await hubFor(env, c.clickerId).releaseRun("run_web_clickers_busy");
  });

  it("the /internal mirror behaves the same", async () => {
    const p = await addPhone();
    const res = await internal(`/internal/phones/${p.phoneId}/clickers`, { method: "POST" });
    const c = await created(res);
    expect((await getPhone(env.DB, p.phoneId))!.clickerId).toBe(c.clickerId);
    expect((await internal("/internal/phones/ph_nope/clickers", { method: "POST" })).status).toBe(404);
  });
});

describe("POST /api/phones/:phoneId/bridge-token (website twin of /app/bridge-token)", () => {
  it("rotates the attached Clicker's token: the open socket closes 4001, the old token is refused; needs_clicker without one", async () => {
    const p = await addPhone();
    await expectError(await apiPost(`/api/phones/${p.phoneId}/bridge-token`), 409, "needs_clicker", NEEDS);
    await expectError(await apiPost("/api/phones/ph_nope/bridge-token"), 404, "not_found");
    const c = await addClicker();
    await attach(p.phoneId, c.clickerId);
    const bridge = await openBridge(c.clickerId, c.bridgeToken);
    const res = await apiPost(`/api/phones/${p.phoneId}/bridge-token`);
    expect(res.status).toBe(200);
    const { bridgeToken } = AppBridgeTokenResponse.parse(await res.json());
    expect(await bridge.closed).toMatchObject({ code: 4001 });
    await expect(openSocket(`/ws/bridge?rig=${c.clickerId}`, { Authorization: `Bearer ${c.bridgeToken}` })).rejects.toThrow(/401/);
    (await openBridge(c.clickerId, bridgeToken)).ws.close();

    const viaInternal = await internal(`/internal/phones/${p.phoneId}/bridge-token`, { method: "POST" });
    expect(viaInternal.status).toBe(200);
    expect(await bridgeHash(c.clickerId)).toBe(await sha256Hex(AppBridgeTokenResponse.parse(await viaInternal.json()).bridgeToken));
  });
});

describe("POST /api/phones/:phoneId/setup-progress (the computer's reports)", () => {
  it("stores and pushes clicker_wifi / clicker_online live, without touching the phone's last_seen", async () => {
    const p = await addPhone();
    const ui = await phoneUi(p.phoneId);
    await ui.next((m) => m.t === "status");
    expect((await apiPost(`/api/phones/${p.phoneId}/setup-progress`, { step: "clicker_wifi", state: "done", detail: "Home" })).status).toBe(204);
    const pushed = await ui.next((m) => m.t === "status" && (m.status as RigStatus).phones?.[0]?.setup?.clicker_wifi?.state === "done");
    expect((pushed.status as RigStatus).phones![0]!.setup!.clicker_wifi).toEqual({ state: "done", detail: "Home", at: expect.any(Number) });
    expect((await apiPost(`/api/phones/${p.phoneId}/setup-progress`, { step: "clicker_online", state: "active" })).status).toBe(204);
    const row = (await getPhone(env.DB, p.phoneId))!;
    expect(row.setup.clicker_online?.state).toBe("active");
    expect(row.lastSeen).toBeNull(); // the phone never checked in; the computer did
    expect((await summary(p.phoneId)).setup.clicker_wifi?.state).toBe("done");
    ui.ws.close();
  });

  it("leaves a known last_seen as it was", async () => {
    const p = await linkedPhone(null, "android");
    await waitFor(async () => (await getPhone(env.DB, p.phoneId))!.lastSeen !== null);
    const before = (await getPhone(env.DB, p.phoneId))!.lastSeen;
    await new Promise((r) => setTimeout(r, 5));
    expect((await apiPost(`/api/phones/${p.phoneId}/setup-progress`, { step: "clicker_wifi", state: "active" })).status).toBe(204);
    expect((await getPhone(env.DB, p.phoneId))!.lastSeen).toBe(before);
    p.socket.ws.close();
  });

  it("only the computer's steps: clicker_connected and others → 400 (a pending attach is never finished here); unknown phone → 404", async () => {
    const p = await addPhone();
    const c = await addClicker();
    await attach(p.phoneId, c.clickerId);
    for (const step of ["clicker_connected", "clicker_found", "linked", "test_tap", "ready", "nope"]) {
      expect((await apiPost(`/api/phones/${p.phoneId}/setup-progress`, { step, state: "done" })).status, step).toBe(400);
    }
    expect((await apiPost(`/api/phones/${p.phoneId}/setup-progress`, { step: "clicker_wifi", state: "maybe" })).status).toBe(400);
    expect((await apiPost(`/api/phones/${p.phoneId}/setup-progress`, { step: "clicker_wifi", state: "done", detail: "x".repeat(201) })).status).toBe(400);
    expect((await apiPost(`/api/phones/${p.phoneId}/setup-progress`)).status).toBe(400);
    const row = (await getPhone(env.DB, p.phoneId))!;
    expect(row.attachState).toBe("pending");
    expect(row.setup).toEqual({});
    await expectError(await apiPost("/api/phones/ph_nope/setup-progress", { step: "clicker_wifi", state: "done" }), 404, "not_found");
  });
});

describe("skipped never undoes done for clicker_wifi / clicker_online", () => {
  it("the phone's 'Not needed' after the computer's done keeps done; other transitions work as before", async () => {
    const p = await addPhone();
    const web = (step: string, state: string) => apiPost(`/api/phones/${p.phoneId}/setup-progress`, { step, state });
    const phone = (step: string, state: string) => appPost("/app/setup-progress", p.phoneToken, { step, state });
    expect((await web("clicker_wifi", "done")).status).toBe(204);
    expect((await web("clicker_online", "done")).status).toBe(204);
    const done = (await getPhone(env.DB, p.phoneId))!.setup;

    expect((await phone("clicker_wifi", "skipped")).status).toBe(204);
    expect((await phone("clicker_online", "skipped")).status).toBe(204);
    expect((await web("clicker_wifi", "skipped")).status).toBe(204);
    let setup = (await getPhone(env.DB, p.phoneId))!.setup;
    expect(setup.clicker_wifi).toEqual(done.clicker_wifi); // the stored record, `at` included
    expect(setup.clicker_online).toEqual(done.clicker_online);

    // Anything but skipped still replaces done; skipped over a non-done record is stored.
    expect((await phone("clicker_wifi", "failed")).status).toBe(204);
    expect((await phone("clicker_wifi", "skipped")).status).toBe(204);
    setup = (await getPhone(env.DB, p.phoneId))!.setup;
    expect(setup.clicker_wifi?.state).toBe("skipped");
    // Other steps: skipped replaces done as before.
    expect((await phone("screen", "done")).status).toBe(204);
    expect((await phone("screen", "skipped")).status).toBe(204);
    expect((await getPhone(env.DB, p.phoneId))!.setup.screen?.state).toBe("skipped");
  });
});

describe("new Clicker reuse (/app/clickers and /api/phones/:phoneId/clickers)", () => {
  it("started on the website, finished on the phone: the same Clicker with a fresh token; the old one no longer opens the bridge", async () => {
    const p = await addPhone();
    const first = await webNewClicker(p.phoneId);
    const firstHash = await bridgeHash(first.clickerId);
    const again = await appNewClicker(p.phoneToken);
    expect(again.clickerId).toBe(first.clickerId);
    expect(again.bridgeToken).not.toBe(first.bridgeToken);
    expect(await bridgeHash(first.clickerId)).not.toBe(firstHash);
    expect(await bridgeHash(first.clickerId)).toBe(await sha256Hex(again.bridgeToken));
    expect(await rigsServing(p.phoneId)).toBe(1);
    expect(await getPhone(env.DB, p.phoneId)).toMatchObject({ clickerId: first.clickerId, attachState: "pending" });
    await expect(openSocket(`/ws/bridge?rig=${first.clickerId}`, { Authorization: `Bearer ${first.bridgeToken}` })).rejects.toThrow(/401/);
    (await openBridge(first.clickerId, again.bridgeToken)).ws.close();
  });

  it("started on the phone, then the website (or twice on one side): still one Clicker; attached stays attached", async () => {
    const p = await addPhone();
    const first = await appNewClicker(p.phoneToken);
    expect((await appPost("/app/setup-progress", p.phoneToken, { step: "clicker_connected", state: "done" })).status).toBe(204);
    expect((await getPhone(env.DB, p.phoneId))!.attachState).toBe("attached");
    const web = await webNewClicker(p.phoneId);
    const web2 = await webNewClicker(p.phoneId);
    expect(web.clickerId).toBe(first.clickerId);
    expect(web2.clickerId).toBe(first.clickerId);
    expect(new Set([first.bridgeToken, web.bridgeToken, web2.bridgeToken]).size).toBe(3);
    expect(await getPhone(env.DB, p.phoneId)).toMatchObject({ clickerId: first.clickerId, attachState: "attached" });
    expect(await rigsServing(p.phoneId)).toBe(1);
  });

  it("a reused Clicker with no attach state becomes pending and serves the phone again if it served none", async () => {
    const p = await addPhone();
    const c = await addClicker(); // created for setup, never said hello
    await env.DB.prepare("UPDATE phones SET clicker_id = ?, attach_state = NULL WHERE id = ?").bind(c.clickerId, p.phoneId).run();
    const reused = await webNewClicker(p.phoneId);
    expect(reused.clickerId).toBe(c.clickerId);
    expect(await getPhone(env.DB, p.phoneId)).toMatchObject({ clickerId: c.clickerId, attachState: "pending" });
    expect((await getClicker(env.DB, c.clickerId))!.activePhoneId).toBe(p.phoneId);
    expect((await summary(p.phoneId)).clicker).toMatchObject({ state: "pending", id: c.clickerId });
  });

  it("not reused once the Clicker said hello: a new Clicker, the old one keeps its token", async () => {
    const p = await addPhone();
    const first = await webNewClicker(p.phoneId);
    const bridge = await openBridge(first.clickerId, first.bridgeToken, { fw: "0.3.4" });
    await waitFor(async () => (await getClicker(env.DB, first.clickerId))!.fw === "0.3.4");
    bridge.ws.close();
    const hash = await bridgeHash(first.clickerId);
    const second = await appNewClicker(p.phoneToken);
    expect(second.clickerId).not.toBe(first.clickerId);
    expect(await bridgeHash(first.clickerId)).toBe(hash);
    expect((await getPhone(env.DB, p.phoneId))!.clickerId).toBe(second.clickerId);
  });

  it("not reused once a bridge socket was accepted, even before its hello was stored", async () => {
    const p = await addPhone();
    const first = await webNewClicker(p.phoneId);
    const bridge = await openBridge(first.clickerId, first.bridgeToken, false);
    await waitFor(async () => (await hubFor(env, first.clickerId).status()).bridge.online);
    const second = await webNewClicker(p.phoneId);
    expect(second.clickerId).not.toBe(first.clickerId);
    bridge.ws.close();
  });

  it("not reused when another phone is attached to it", async () => {
    const a = await addPhone();
    const b = await addPhone();
    const first = await appNewClicker(a.phoneToken);
    await attach(b.phoneId, first.clickerId);
    const hash = await bridgeHash(first.clickerId);
    const second = await webNewClicker(a.phoneId);
    expect(second.clickerId).not.toBe(first.clickerId);
    expect(await bridgeHash(first.clickerId)).toBe(hash);
    expect((await getPhone(env.DB, b.phoneId))!.clickerId).toBe(first.clickerId);
  });

  it("never reuses a legacy rig (POST /api/rigs), even one that never said hello", async () => {
    const rig = await createRig("android");
    const res = await appPost("/app/clickers", rig.phoneToken);
    const c = await created(res);
    expect(c.clickerId).not.toBe(rig.rigId);
    (await openBridge(rig.rigId, rig.bridgeToken)).ws.close(); // the rig's token still works
  });
});
