import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { CmdEnvelope, FrameRequest, hubErrorCode, SaveScreenshotResponse, TreeRequest, TreeSnapshot, WaitRequest } from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import { DoHubClient, hubFor } from "../../src/hub/client.js";
import type { DeviceHub } from "../../src/hub/DeviceHub.js";
import { encodeBase64 } from "../../src/hub/frames.js";
import { hubRigPort } from "../../src/recipes/rigPort.js";
import { BASE, createRig, internal } from "../routes/helpers.js";
import { openBridge, openPhone, openUi, sleep, type TestSocket } from "./sockets.js";

const EVENTS = { events: true, saveImage: true };
const nodes = [{ id: "n1", text: "Inbox", cls: "android.widget.TextView", clickable: true, editable: false, x: 0.1, y: 0.2, w: 0.3, h: 0.04 }];
const tree = (over: Record<string, unknown> = {}) => ({ ts: 1700000000000, w: 1080, h: 2400, a11y: nodes, fg: "com.example.mail", settled: true, ...over });
const is = (t: string) => (m: Record<string, unknown>) => m.t === t;

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try { await p; } catch (e) { return e; }
  throw new Error("expected a rejection");
}

async function rigWithPhone(platform: "ios" | "android" = "android", caps: Record<string, boolean> = EVENTS) {
  const rig = await createRig(platform);
  const phone = await openPhone(rig.rigId, rig.phoneToken, platform, caps);
  const hub = hubFor(env, rig.rigId);
  for (let i = 0; i < 100 && !(await hub.status()).phone.platform; i++) await sleep(10);
  return { rig, phone, hub };
}

/** Answers every request of type `t` with `reply(req)`. */
function answer(phone: TestSocket, t: string, reply: (req: Record<string, unknown> & { id: string }) => unknown): void {
  phone.ws.addEventListener("message", (e) => {
    const m = JSON.parse(String(e.data)) as Record<string, unknown> & { id: string };
    if (m.t === t) phone.send(reply(m));
  });
}

describe("getTree", () => {
  it("sends tree_req with the defaults and returns the TreeSnapshot (no t/id)", async () => {
    const { phone, hub } = await rigWithPhone();
    answer(phone, "tree_req", (r) => ({ t: "tree", id: r.id, ...tree() }));
    const snap = await hub.getTree({});
    expect(snap).toEqual(tree());
    expect(TreeRequest.parse(await phone.next(is("tree_req")))).toMatchObject({ quietMs: 150, maxSettleMs: 1500 });
  });

  it("passes quietMs / maxSettleMs through and leaves fg out when the phone doesn't send it", async () => {
    const { phone, hub } = await rigWithPhone();
    answer(phone, "tree_req", (r) => ({ t: "tree", id: r.id, ...tree({ fg: undefined, settled: false }) }));
    const snap = await hub.getTree({ quietMs: 50, maxSettleMs: 400, runId: "r1" });
    expect(snap).not.toHaveProperty("fg");
    expect(snap.settled).toBe(false);
    const req = await phone.next(is("tree_req"));
    expect(req).toMatchObject({ quietMs: 50, maxSettleMs: 400 });
    expect(req).not.toHaveProperty("runId");
  });

  it("does not store anything or append a run event", async () => {
    const { rig, phone, hub } = await rigWithPhone();
    answer(phone, "tree_req", (r) => ({ t: "tree", id: r.id, ...tree() }));
    const ui = await openUi(rig.rigId);
    await hub.getTree({ runId: "run-t" });
    await sleep(50);
    expect(ui.all(is("event"))).toHaveLength(0);
    expect((await env.FRAMES.list({ prefix: `frames/${rig.rigId}/` })).objects).toHaveLength(0);
  });

  it("tree_err no_tree → unsupported_on_platform naming the accessibility service", async () => {
    const { phone, hub } = await rigWithPhone();
    answer(phone, "tree_req", (r) => ({ t: "tree_err", id: r.id, err: "no_tree" }));
    const e = await rejection(hub.getTree({}));
    expect(hubErrorCode(e)).toBe("unsupported_on_platform");
    expect((e as Error).message).toContain("Let the AI see the screen");
  });

  it("tree_err internal → internal", async () => {
    const { phone, hub } = await rigWithPhone();
    answer(phone, "tree_req", (r) => ({ t: "tree_err", id: r.id, err: "internal" }));
    expect(hubErrorCode(await rejection(hub.getTree({})))).toBe("internal");
  });

  it("caps.events false (iOS hello without events) → unsupported_on_platform, nothing sent", async () => {
    const { phone, hub } = await rigWithPhone("ios", {});
    expect(hubErrorCode(await rejection(hub.getTree({})))).toBe("unsupported_on_platform");
    expect(phone.all(is("tree_req"))).toHaveLength(0);
  });

  it("no phone → phone_offline", async () => {
    const rig = await createRig("android");
    expect(hubErrorCode(await rejection(hubFor(env, rig.rigId).getTree({})))).toBe("phone_offline");
  });

  it("bad options → bad_request", async () => {
    const { hub } = await rigWithPhone();
    expect(hubErrorCode(await rejection(hub.getTree({ quietMs: 5000 })))).toBe("bad_request");
  });

  it("no reply within maxSettleMs + base → timeout, and the phone stays connected", async () => {
    const { hub } = await rigWithPhone();
    await runInDurableObject(hub, (h: DeviceHub) => { h.frameBaseMs = 100; });
    const started = Date.now();
    expect(hubErrorCode(await rejection(hub.getTree({ maxSettleMs: 200 })))).toBe("timeout");
    expect(Date.now() - started).toBeGreaterThanOrEqual(290);
    expect((await hub.status()).phone.online).toBe(true);
  });

  it("tree_req is sent only after the previous command's ack", async () => {
    const { rig, phone, hub } = await rigWithPhone();
    answer(phone, "tree_req", (r) => ({ t: "tree", id: r.id, ...tree() }));
    const bridge = await openBridge(rig.rigId, rig.bridgeToken, { mode: "touch" }); // android: no set_mode from the hub
    const cmd = hub.sendCommand({ cmd: { op: "tap", x: 0.5, y: 0.5 } });
    const snap = hub.getTree({});
    const sent = CmdEnvelope.parse(await bridge.next(is("cmd")));
    await sleep(100);
    expect(phone.all(is("tree_req"))).toHaveLength(0);
    bridge.send({ t: "ack", id: sent.id, ok: true, durMs: 60 });
    await cmd;
    expect((await snap).a11y).toEqual(nodes);
    expect(phone.all(is("tree_req"))).toHaveLength(1);
  });

  it("caps from the hello are persisted with the other hello data (survive hibernation)", async () => {
    const { hub } = await rigWithPhone();
    const row = await runInDurableObject(hub, (_h: DeviceHub, state) =>
      state.storage.sql.exec<{ v: string }>("SELECT v FROM hub_state WHERE k = 'state'").one().v);
    const phones = Object.values(JSON.parse(row).phones as Record<string, { caps?: unknown }>);
    expect(phones.map((p) => p.caps)).toEqual([{ events: true, saveImage: true, launch: false, wake: false }]);
  });
});

describe("waitText", () => {
  it("hit: sends wait_req with the contract defaults and returns { hit, tree }", async () => {
    const { phone, hub } = await rigWithPhone();
    answer(phone, "wait_req", (r) => ({ t: "wait", id: r.id, hit: true, tree: tree() }));
    expect(await hub.waitText({ text: "Inbox" })).toEqual({ hit: true, tree: tree() });
    expect(WaitRequest.parse(await phone.next(is("wait_req")))).toMatchObject({ text: "Inbox", absent: false, timeoutMs: 10_000,
      quietMs: 150, maxSettleMs: 1500 });
  });

  it("miss: hit false with the last tree; absent / timeoutMs passed through", async () => {
    const { phone, hub } = await rigWithPhone();
    answer(phone, "wait_req", (r) => ({ t: "wait", id: r.id, hit: false, tree: tree({ settled: false }) }));
    const res = await hub.waitText({ text: "Sending", absent: true, timeoutMs: 2000, quietMs: 0, maxSettleMs: 0, runId: "r" });
    expect(res.hit).toBe(false);
    expect(res.tree.settled).toBe(false);
    expect(await phone.next(is("wait_req"))).toMatchObject({ text: "Sending", absent: true, timeoutMs: 2000, quietMs: 0, maxSettleMs: 0 });
  });

  it("phone disconnecting mid-wait → phone_offline", async () => {
    const { phone, hub } = await rigWithPhone();
    const p = hub.waitText({ text: "Inbox", timeoutMs: 30_000 });
    await phone.next(is("wait_req"));
    phone.ws.close(1000, "bye");
    expect(hubErrorCode(await rejection(p))).toBe("phone_offline");
  });

  it("tree_err no_tree → unsupported_on_platform; caps false → unsupported_on_platform", async () => {
    const { phone, hub } = await rigWithPhone();
    answer(phone, "wait_req", (r) => ({ t: "tree_err", id: r.id, err: "no_tree" }));
    expect(hubErrorCode(await rejection(hub.waitText({ text: "x" })))).toBe("unsupported_on_platform");
    const ios = await rigWithPhone("ios", {});
    expect(hubErrorCode(await rejection(ios.hub.waitText({ text: "x" })))).toBe("unsupported_on_platform");
  });

  it("timeout = timeoutMs + maxSettleMs + base", async () => {
    const { hub } = await rigWithPhone();
    await runInDurableObject(hub, (h: DeviceHub) => { h.frameBaseMs = 50; });
    const started = Date.now();
    expect(hubErrorCode(await rejection(hub.waitText({ text: "x", timeoutMs: 150, maxSettleMs: 100 })))).toBe("timeout");
    expect(Date.now() - started).toBeGreaterThanOrEqual(290);
  });

  it("invalid input → bad_request", async () => {
    const { hub } = await rigWithPhone();
    expect(hubErrorCode(await rejection(hub.waitText({ text: "" })))).toBe("bad_request");
    expect(hubErrorCode(await rejection(hub.waitText({ text: "x", timeoutMs: 60_001 })))).toBe("bad_request");
  });
});

describe("saveScreenshot", () => {
  it("ok → { name }", async () => {
    const { phone, hub } = await rigWithPhone();
    answer(phone, "save_image_req", (r) => ({ t: "save_image", id: r.id, ok: true, name: "Screenshot_20261114.png" }));
    expect(await hub.saveScreenshot({ runId: "r" })).toEqual({ name: "Screenshot_20261114.png" });
  });

  it("not_broadcasting → phone_offline (screen capture is off)", async () => {
    const { phone, hub } = await rigWithPhone();
    answer(phone, "save_image_req", (r) => ({ t: "save_image", id: r.id, ok: false, err: "not_broadcasting" }));
    const e = await rejection(hub.saveScreenshot({}));
    expect(hubErrorCode(e)).toBe("phone_offline");
    expect((e as Error).message).toContain("isn't sharing its screen");
  });

  it("internal → internal", async () => {
    const { phone, hub } = await rigWithPhone();
    answer(phone, "save_image_req", (r) => ({ t: "save_image", id: r.id, ok: false, err: "internal" }));
    expect(hubErrorCode(await rejection(hub.saveScreenshot({})))).toBe("internal");
  });

  it("caps.saveImage false → unsupported_on_platform", async () => {
    const { phone, hub } = await rigWithPhone("android", { events: true });
    expect(hubErrorCode(await rejection(hub.saveScreenshot({})))).toBe("unsupported_on_platform");
    expect(phone.all(is("save_image_req"))).toHaveLength(0);
  });

  it("no reply → timeout after saveImageMs", async () => {
    const { hub } = await rigWithPhone();
    await runInDurableObject(hub, (h: DeviceHub) => { h.saveImageMs = 100; });
    expect(hubErrorCode(await rejection(hub.saveScreenshot({})))).toBe("timeout");
  });
});

describe("frames with event-driven settle", () => {
  it("frame_req carries quietMs / maxSettleMs unchanged", async () => {
    const { phone, hub } = await rigWithPhone();
    answer(phone, "frame_req", (r) => ({ t: "frame", id: r.id, ts: 1, w: 1206, h: 2622, jpegB64: encodeBase64(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])), ocr: [] }));
    await hub.getFrame({ settleMs: 0, quietMs: 120, maxSettleMs: 900 });
    expect(FrameRequest.parse(await phone.next(is("frame_req")))).toMatchObject({ quietMs: 120, maxSettleMs: 900 });
  });
});

describe("recipe replay HubClient (DO RPC)", () => {
  it("implements getTree, waitText and saveScreenshot", async () => {
    const { rig, phone } = await rigWithPhone();
    answer(phone, "tree_req", (r) => ({ t: "tree", id: r.id, ...tree() }));
    answer(phone, "wait_req", (r) => ({ t: "wait", id: r.id, hit: true, tree: tree() }));
    answer(phone, "save_image_req", (r) => ({ t: "save_image", id: r.id, ok: true, name: "shot.png" }));
    const client = hubRigPort(env, rig.rigId, "run-x").hub;
    expect(client).toBeInstanceOf(DoHubClient);
    expect(await client.getTree!({})).toEqual(tree());
    expect(await client.waitText!({ text: "Inbox" })).toEqual({ hit: true, tree: tree() });
    expect(await client.saveScreenshot!()).toEqual({ name: "shot.png" });
  });

  it("unsupported_on_platform survives RPC so performAction can fall back to frames", async () => {
    const { rig } = await rigWithPhone("ios", {});
    const client = DoHubClient.forRig(env, rig.rigId, "run-y");
    expect(hubErrorCode(await rejection(client.getTree({})))).toBe("unsupported_on_platform");
  });
});

describe("internal routes: tree, wait, screenshot", () => {
  const post = (path: string, data: unknown) =>
    internal(path, { method: "POST", body: typeof data === "string" ? data : JSON.stringify(data) });

  it("require the internal token", async () => {
    const { rig, phone } = await rigWithPhone();
    for (const r of ["tree", "wait", "screenshot"]) {
      for (const auth of ["Bearer wrong", ""]) {
        const res = await exports.default.fetch(`${BASE}/internal/rigs/${rig.rigId}/${r}`, { method: "POST", body: JSON.stringify({ text: "x" }),
          headers: { "Content-Type": "application/json", ...(auth ? { Authorization: auth } : {}) } });
        expect(res.status, `${r} ${auth}`).toBe(401);
      }
    }
    expect(phone.messages.filter((m) => typeof m === "object")).toHaveLength(0);
  });

  it("POST tree → TreeSnapshot; bad body → 400; ios → 422; unknown rig → 404", async () => {
    const { rig, phone } = await rigWithPhone();
    answer(phone, "tree_req", (r) => ({ t: "tree", id: r.id, ...tree() }));
    const res = await post(`/internal/rigs/${rig.rigId}/tree`, { quietMs: 100, runId: "r" });
    expect(res.status).toBe(200);
    expect(TreeSnapshot.parse(await res.json())).toEqual(tree());
    expect((await post(`/internal/rigs/${rig.rigId}/tree`, { quietMs: -1 })).status).toBe(400);
    expect((await post(`/internal/rigs/${rig.rigId}/tree`, "nope")).status).toBe(400);
    const ios = await rigWithPhone("ios", {});
    const r422 = await post(`/internal/rigs/${ios.rig.rigId}/tree`, {});
    expect(r422.status).toBe(422);
    expect(await r422.json()).toMatchObject({ error: "unsupported_on_platform" });
    expect((await post("/internal/rigs/nope/tree", {})).status).toBe(404);
  });

  it("POST wait → WaitTextResult; validates text, timeoutMs and runId", async () => {
    const { rig, phone } = await rigWithPhone();
    answer(phone, "wait_req", (r) => ({ t: "wait", id: r.id, hit: r.text === "Inbox", tree: tree() }));
    const res = await post(`/internal/rigs/${rig.rigId}/wait`, { text: "Inbox", timeoutMs: 5000, runId: "r" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ hit: true, tree: tree() });
    for (const bad of [{}, { text: "" }, { text: "x".repeat(201) }, { text: "x", timeoutMs: 60_001 }, { text: "x", quietMs: 2000 },
      { text: "x", runId: 5 }, { text: "x", absent: "yes" }]) {
      const r = await post(`/internal/rigs/${rig.rigId}/wait`, bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(await r.json()).toMatchObject({ error: "bad_request" });
    }
    expect(phone.all(is("wait_req"))).toHaveLength(1);
  });

  it("POST wait with no phone → 503 phone_offline", async () => {
    const rig = await createRig("android");
    const res = await post(`/internal/rigs/${rig.rigId}/wait`, { text: "x" });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "phone_offline" });
  });

  it("POST screenshot → SaveScreenshotResponse; caps false → 422; screen capture off → 503", async () => {
    const { rig, phone } = await rigWithPhone();
    let ok = true;
    answer(phone, "save_image_req", (r) => (ok ? { t: "save_image", id: r.id, ok: true, name: "shot.png" }
      : { t: "save_image", id: r.id, ok: false, err: "not_broadcasting" }));
    const res = await post(`/internal/rigs/${rig.rigId}/screenshot`, { runId: "r" });
    expect(res.status).toBe(200);
    expect(SaveScreenshotResponse.parse(await res.json())).toEqual({ name: "shot.png" });
    ok = false;
    expect((await post(`/internal/rigs/${rig.rigId}/screenshot`, {})).status).toBe(503);
    expect((await post(`/internal/rigs/${rig.rigId}/screenshot`, { runId: 1 })).status).toBe(400);
    const ios = await rigWithPhone("ios", {});
    expect((await post(`/internal/rigs/${ios.rig.rigId}/screenshot`, {})).status).toBe(422);
  });
});
