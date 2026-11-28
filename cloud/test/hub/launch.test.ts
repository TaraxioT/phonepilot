import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { CmdEnvelope, hubErrorCode, LaunchAppResponse, LaunchRequest } from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import { DoHubClient, hubFor } from "../../src/hub/client.js";
import type { DeviceHub } from "../../src/hub/DeviceHub.js";
import { hubRigPort } from "../../src/recipes/rigPort.js";
import { BASE, createRig, internal } from "../routes/helpers.js";
import { openBridge, openPhone, sleep, type TestSocket } from "./sockets.js";

const LAUNCH = { events: true, launch: true };
const is = (t: string) => (m: Record<string, unknown>) => m.t === t;

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try { await p; } catch (e) { return e; }
  throw new Error("expected a rejection");
}

async function rigWithPhone(platform: "ios" | "android" = "android", caps: Record<string, boolean> = LAUNCH) {
  const rig = await createRig(platform);
  const phone = await openPhone(rig.rigId, rig.phoneToken, platform, caps);
  const hub = hubFor(env, rig.rigId);
  for (let i = 0; i < 100 && !(await hub.status()).phone.platform; i++) await sleep(10);
  return { rig, phone, hub };
}

function answer(phone: TestSocket, reply: (req: Record<string, unknown> & { id: string; name: string }) => unknown): void {
  phone.ws.addEventListener("message", (e) => {
    const m = JSON.parse(String(e.data)) as Record<string, unknown> & { id: string; name: string };
    if (m.t === "launch_req") phone.send(reply(m));
  });
}

const opened = (r: { id: string }) => ({ t: "launch", id: r.id, ok: true, pkg: "com.google.android.gm", label: "Gmail" });

describe("launchApp", () => {
  it("sends launch_req { name } (no runId) and resolves { pkg, label }", async () => {
    const { phone, hub } = await rigWithPhone();
    answer(phone, opened);
    expect(await hub.launchApp({ name: "gmail", runId: "r1" })).toEqual({ pkg: "com.google.android.gm", label: "Gmail" });
    const req = LaunchRequest.parse(await phone.next(is("launch_req")));
    expect(req.name).toBe("gmail");
    expect(phone.all(is("launch_req"))[0]).not.toHaveProperty("runId");
  });

  it("not_found → not_found naming the app", async () => {
    const { phone, hub } = await rigWithPhone();
    answer(phone, (r) => ({ t: "launch", id: r.id, ok: false, err: "not_found" }));
    const e = await rejection(hub.launchApp({ name: "Snapchat" }));
    expect(hubErrorCode(e)).toBe("not_found");
    expect((e as Error).message).toContain("no app called Snapchat on the phone");
  });

  it("ambiguous → bad_request listing the candidates as Label (pkg), comma-separated", async () => {
    const { phone, hub } = await rigWithPhone();
    answer(phone, (r) => ({ t: "launch", id: r.id, ok: false, err: "ambiguous",
      candidates: [{ label: "Messages", pkg: "com.google.android.apps.messaging" }, { label: "Messenger", pkg: "com.facebook.orca" }] }));
    const e = await rejection(hub.launchApp({ name: "mess" }));
    expect(hubErrorCode(e)).toBe("bad_request");
    expect((e as Error).message).toContain("Messages (com.google.android.apps.messaging), Messenger (com.facebook.orca)");
  });

  it("internal → internal", async () => {
    const { phone, hub } = await rigWithPhone();
    answer(phone, (r) => ({ t: "launch", id: r.id, ok: false, err: "internal" }));
    expect(hubErrorCode(await rejection(hub.launchApp({ name: "x" })))).toBe("internal");
  });

  it("a malformed launch reply → internal", async () => {
    const { phone, hub } = await rigWithPhone();
    answer(phone, (r) => ({ t: "launch", id: r.id, ok: "yes" }));
    expect(hubErrorCode(await rejection(hub.launchApp({ name: "x" })))).toBe("internal");
  });

  it("caps.launch missing (iOS, older Android app) → unsupported_on_platform, nothing sent", async () => {
    const ios = await rigWithPhone("ios", {});
    expect(hubErrorCode(await rejection(ios.hub.launchApp({ name: "Mail" })))).toBe("unsupported_on_platform");
    expect(ios.phone.all(is("launch_req"))).toHaveLength(0);
    const old = await rigWithPhone("android", { events: true, saveImage: true });
    expect(hubErrorCode(await rejection(old.hub.launchApp({ name: "Gmail" })))).toBe("unsupported_on_platform");
  });

  it("caps.launch is persisted with the other hello caps", async () => {
    const { hub } = await rigWithPhone();
    const row = await runInDurableObject(hub, (_h: DeviceHub, state) =>
      state.storage.sql.exec<{ v: string }>("SELECT v FROM hub_state WHERE k = 'state'").one().v);
    const phones = Object.values(JSON.parse(row).phones as Record<string, { caps?: unknown }>);
    expect(phones.map((p) => p.caps)).toEqual([{ events: true, saveImage: false, launch: true, wake: false }]);
  });

  it("no phone → phone_offline", async () => {
    const rig = await createRig("android");
    expect(hubErrorCode(await rejection(hubFor(env, rig.rigId).launchApp({ name: "Gmail" })))).toBe("phone_offline");
  });

  it("bad input → bad_request", async () => {
    const { hub } = await rigWithPhone();
    for (const bad of [{}, { name: "" }, { name: "x".repeat(101) }, { name: 5 }]) {
      expect(hubErrorCode(await rejection(hub.launchApp(bad))), JSON.stringify(bad)).toBe("bad_request");
    }
  });

  it("no reply → timeout after launchMs; the phone stays connected", async () => {
    const { hub } = await rigWithPhone();
    await runInDurableObject(hub, (h: DeviceHub) => { h.launchMs = 100; });
    expect(hubErrorCode(await rejection(hub.launchApp({ name: "Gmail" })))).toBe("timeout");
    expect((await hub.status()).phone.online).toBe(true);
  });

  it("launch_req is sent only after the previous command's ack", async () => {
    const { rig, phone, hub } = await rigWithPhone();
    answer(phone, opened);
    const bridge = await openBridge(rig.rigId, rig.bridgeToken, { mode: "touch" }); // android: no set_mode from the hub
    const cmd = hub.sendCommand({ cmd: { op: "tap", x: 0.5, y: 0.5 } });
    const launched = hub.launchApp({ name: "Gmail" });
    const sent = CmdEnvelope.parse(await bridge.next(is("cmd")));
    await sleep(100);
    expect(phone.all(is("launch_req"))).toHaveLength(0);
    bridge.send({ t: "ack", id: sent.id, ok: true, durMs: 60 });
    await cmd;
    expect((await launched).pkg).toBe("com.google.android.gm");
  });

  it("phone disconnecting mid-launch → phone_offline", async () => {
    const { phone, hub } = await rigWithPhone();
    const p = hub.launchApp({ name: "Gmail" });
    await phone.next(is("launch_req"));
    phone.ws.close(1000, "bye");
    expect(hubErrorCode(await rejection(p))).toBe("phone_offline");
  });
});

describe("recipe replay HubClient (DO RPC)", () => {
  it("implements launchApp; error codes survive RPC", async () => {
    const { rig, phone } = await rigWithPhone();
    answer(phone, (r) => (r.name === "Gmail" ? opened(r) : { t: "launch", id: r.id, ok: false, err: "not_found" }));
    const client = hubRigPort(env, rig.rigId, "run-l").hub;
    expect(client).toBeInstanceOf(DoHubClient);
    expect(await client.launchApp!({ name: "Gmail" })).toEqual({ pkg: "com.google.android.gm", label: "Gmail" });
    expect(hubErrorCode(await rejection(client.launchApp!({ name: "Nope" })))).toBe("not_found");
    const ios = await rigWithPhone("ios", {});
    expect(hubErrorCode(await rejection(DoHubClient.forRig(env, ios.rig.rigId).launchApp({ name: "Mail" })))).toBe("unsupported_on_platform");
  });
});

describe("POST /internal/rigs/:rigId/launch", () => {
  const post = (path: string, data: unknown) =>
    internal(path, { method: "POST", body: typeof data === "string" ? data : JSON.stringify(data) });

  it("requires the internal token", async () => {
    const { rig, phone } = await rigWithPhone();
    for (const auth of ["Bearer wrong", ""]) {
      const res = await exports.default.fetch(`${BASE}/internal/rigs/${rig.rigId}/launch`, { method: "POST", body: JSON.stringify({ name: "x" }),
        headers: { "Content-Type": "application/json", ...(auth ? { Authorization: auth } : {}) } });
      expect(res.status, auth).toBe(401);
    }
    expect(phone.all(is("launch_req"))).toHaveLength(0);
  });

  it("→ LaunchAppResponse; not_found 404; ambiguous 400; bad body 400; no caps 422; no phone 503; unknown rig 404", async () => {
    const { rig, phone } = await rigWithPhone();
    answer(phone, (r) => (r.name === "Gmail" ? opened(r) : r.name === "mess"
      ? { t: "launch", id: r.id, ok: false, err: "ambiguous", candidates: [{ label: "Messages", pkg: "a.b" }, { label: "Messenger", pkg: "c.d" }] }
      : { t: "launch", id: r.id, ok: false, err: "not_found" }));
    const res = await post(`/internal/rigs/${rig.rigId}/launch`, { name: "Gmail", runId: "r" });
    expect(res.status).toBe(200);
    expect(LaunchAppResponse.parse(await res.json())).toEqual({ pkg: "com.google.android.gm", label: "Gmail" });

    const nf = await post(`/internal/rigs/${rig.rigId}/launch`, { name: "Nope" });
    expect(nf.status).toBe(404);
    expect(await nf.json()).toMatchObject({ error: "not_found", detail: expect.stringContaining("no app called Nope on the phone") });

    const amb = await post(`/internal/rigs/${rig.rigId}/launch`, { name: "mess" });
    expect(amb.status).toBe(400);
    expect(await amb.json()).toMatchObject({ error: "bad_request", detail: expect.stringContaining("Messages (a.b), Messenger (c.d)") });

    for (const bad of [{}, { name: "" }, { name: "x".repeat(101) }, { name: "x", runId: 1 }, "nope"]) {
      expect((await post(`/internal/rigs/${rig.rigId}/launch`, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect(phone.all(is("launch_req"))).toHaveLength(3);

    const ios = await rigWithPhone("ios", {});
    const r422 = await post(`/internal/rigs/${ios.rig.rigId}/launch`, { name: "Mail" });
    expect(r422.status).toBe(422);
    expect(await r422.json()).toMatchObject({ error: "unsupported_on_platform" });

    const lonely = await createRig("android");
    expect((await post(`/internal/rigs/${lonely.rigId}/launch`, { name: "Gmail" })).status).toBe(503);
    expect((await post("/internal/rigs/nope/launch", { name: "Gmail" })).status).toBe(404);
  });
});
