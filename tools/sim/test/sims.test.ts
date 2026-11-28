import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import {
  CmdEnvelope, ClipboardSet, DeviceAck, FrameRequest, FrameResponse, LaunchRequest, LaunchResponse, MAX_JPEG_BYTES, PhoneAck, BridgeHello, PhoneHello,
  SaveImageRequest, SaveImageResponse, TreeError, TreeRequest, TreeResponse, WaitRequest, WaitResponse,
} from "@phonepilot/contracts";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { startFakeBridge } from "../src/fakeBridge.js";
import { matchLaunch, startFakePhone } from "../src/fakePhone.js";

const FRAMES = join(import.meta.dirname, "..", "frames", "ios-home");
const ULID_A = "01JCF8Z5Q7H3K9M2N4P6R8T0VW";

let wss: WebSocketServer;
let url: string;
let closers: Array<() => Promise<void> | void>;

/** In-process stand-in for the DeviceHub: resolves with the first socket and a message queue. */
function nextClient() {
  return new Promise<{ ws: WebSocket; path: string; auth: string | undefined; next: () => Promise<unknown> }>((resolve) => {
    wss.once("connection", (ws, req) => {
      const queue: unknown[] = [];
      const waiters: Array<(v: unknown) => void> = [];
      ws.on("message", (data, isBinary) => {
        const text = data.toString();
        const v = isBinary ? data : text === "ping" ? "ping" : JSON.parse(text);
        const w = waiters.shift();
        if (w) w(v); else queue.push(v);
      });
      resolve({
        ws, path: req.url ?? "", auth: req.headers.authorization,
        next: () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiters.push(r))),
      });
    });
  });
}

beforeEach(async () => {
  closers = [];
  wss = new WebSocketServer({ port: 0 });
  await once(wss, "listening");
  const addr = wss.address();
  if (!addr || typeof addr === "string") throw new Error("unexpected address");
  url = `ws://127.0.0.1:${addr.port}`;
});

afterEach(async () => {
  for (const c of closers) await c();
  await new Promise<void>((r) => wss.close(() => r()));
});

describe("fake bridge", () => {
  test("connects to /ws/bridge with a bearer token and says hello", async () => {
    const client = nextClient();
    const bridge = await startFakeBridge({ url, rig: "rig_1", token: "tok", log: () => {} });
    closers.push(() => bridge.close());
    const c = await client;
    expect(c.path).toBe("/ws/bridge?rig=rig_1");
    expect(c.auth).toBe("Bearer tok");
    expect(BridgeHello.parse(await c.next())).toMatchObject({ rigId: "rig_1", bleConnected: true });
  });

  test("fake bridge re-acks a duplicate id without logging a second execution", async () => {
    const client = nextClient();
    const lines: string[] = [];
    const bridge = await startFakeBridge({ url, rig: "rig_1", token: "tok", log: (l) => lines.push(l) });
    closers.push(() => bridge.close());
    const c = await client;
    await c.next(); // hello
    const env = CmdEnvelope.parse({ t: "cmd", id: ULID_A, cmd: { op: "tap", x: 0.5, y: 0.5 } });
    c.ws.send(JSON.stringify(env));
    const first = DeviceAck.parse(await c.next());
    c.ws.send(JSON.stringify(env));
    const second = DeviceAck.parse(await c.next());
    expect(first).toMatchObject({ id: ULID_A, ok: true });
    expect(second).toEqual(first);
    expect(bridge.executed).toHaveLength(1);
    expect(lines.filter((l) => l.includes(ULID_A))).toHaveLength(1);
    expect(JSON.parse(lines.find((l) => l.includes(ULID_A))!)).toMatchObject({ id: ULID_A, cmd: { op: "tap" } });
  });

  test("fails at the configured rate with a valid AckError", async () => {
    const client = nextClient();
    const bridge = await startFakeBridge({ url, rig: "rig_1", token: "tok", failRate: 1, log: () => {} });
    closers.push(() => bridge.close());
    const c = await client;
    await c.next();
    c.ws.send(JSON.stringify({ t: "cmd", id: ULID_A, cmd: { op: "status" } }));
    const ack = DeviceAck.parse(await c.next());
    expect(ack.ok).toBe(false);
    expect(ack.err).toBeDefined();
  });

  test("answers an invalid command with bad_command", async () => {
    const client = nextClient();
    const bridge = await startFakeBridge({ url, rig: "rig_1", token: "tok", log: () => {} });
    closers.push(() => bridge.close());
    const c = await client;
    await c.next();
    c.ws.send(JSON.stringify({ t: "cmd", id: ULID_A, cmd: { op: "tap", x: 3, y: 0 } }));
    expect(DeviceAck.parse(await c.next())).toMatchObject({ id: ULID_A, ok: false, err: "bad_command" });
    expect(bridge.executed).toHaveLength(0);
  });
});

describe("fake phone", () => {
  test("fake phone answers frame_req with a FrameResponse that parses and whose jpeg ≤ 512 KiB", async () => {
    const client = nextClient();
    const phone = await startFakePhone({ url, rig: "rig_1", token: "tok", platform: "ios", frames: FRAMES, log: () => {} });
    closers.push(() => phone.close());
    const c = await client;
    expect(c.path).toBe("/ws/phone?rig=rig_1");
    const hello = PhoneHello.parse(await c.next());
    expect(hello.platform).toBe("ios");
    const ids = ["f1", "f2"];
    const seen = new Set<string>();
    for (const id of ids) {
      c.ws.send(JSON.stringify(FrameRequest.parse({ t: "frame_req", id, settleMs: 0 })));
      const frame = FrameResponse.parse(await c.next());
      expect(frame.id).toBe(id);
      expect(Buffer.from(frame.jpegB64, "base64").byteLength).toBeLessThanOrEqual(MAX_JPEG_BYTES);
      expect(frame.h).toBeGreaterThan(frame.w); // portrait
      expect(frame.ocr.length).toBeGreaterThan(0);
      seen.add(frame.jpegB64);
    }
    expect(seen.size).toBe(2); // cycles through the directory
  });

  test("android answers clipboard_set with ok, ios with not ok", async () => {
    for (const platform of ["android", "ios"] as const) {
      const client = nextClient();
      const phone = await startFakePhone({ url, rig: "rig_1", token: "tok", platform, frames: FRAMES, log: () => {} });
      const c = await client;
      await c.next();
      c.ws.send(JSON.stringify(ClipboardSet.parse({ t: "clipboard_set", id: "c1", text: "Grüße" })));
      expect(PhoneAck.parse(await c.next())).toEqual({ t: "ack", id: "c1", ok: platform === "android" });
      await phone.close();
    }
  });
});

describe("review fixes", () => {
  test("CLIs run from the repo root (tsx resolved from the sim package)", () => {
    const root = join(import.meta.dirname, "..", "..", "..");
    for (const bin of ["sim-bridge.mjs", "sim-phone.mjs"]) {
      const r = spawnSync(process.execPath, [join(import.meta.dirname, "..", "bin", bin)], { cwd: root, encoding: "utf8" });
      expect(r.stderr, bin).toContain("usage:");
      expect(r.status, bin).toBe(2);
    }
  });

  test("realtime: the ack waits out the gesture (tap holdMs)", async () => {
    const client = nextClient();
    const bridge = await startFakeBridge({ url, rig: "rig_1", token: "tok", log: () => {} });
    closers.push(() => bridge.close());
    const c = await client;
    await c.next();
    const t0 = Date.now();
    c.ws.send(JSON.stringify({ t: "cmd", id: ULID_A, cmd: { op: "tap", x: 0.5, y: 0.5, holdMs: 250 } }));
    const ack = DeviceAck.parse(await c.next());
    expect(Date.now() - t0).toBeGreaterThanOrEqual(240);
    expect(ack.durMs).toBeGreaterThanOrEqual(240);
  });

  test("a duplicate that arrives while the command is still running is not executed twice", async () => {
    const client = nextClient();
    const bridge = await startFakeBridge({ url, rig: "rig_1", token: "tok", log: () => {} });
    closers.push(() => bridge.close());
    const c = await client;
    await c.next();
    const env = JSON.stringify({ t: "cmd", id: ULID_A, cmd: { op: "long_press", x: 0.5, y: 0.5, holdMs: 300 } });
    c.ws.send(env);
    c.ws.send(env);
    const a1 = DeviceAck.parse(await c.next());
    const a2 = DeviceAck.parse(await c.next());
    expect(a2).toEqual(a1);
    expect(bridge.executed).toHaveLength(1);
  });

  test("realtime can be turned off for fast tests", async () => {
    const client = nextClient();
    const bridge = await startFakeBridge({ url, rig: "rig_1", token: "tok", realtime: false, log: () => {} });
    closers.push(() => bridge.close());
    const c = await client;
    await c.next();
    const t0 = Date.now();
    c.ws.send(JSON.stringify({ t: "cmd", id: ULID_A, cmd: { op: "long_press", x: 0.5, y: 0.5, holdMs: 2000 } }));
    await c.next();
    expect(Date.now() - t0).toBeLessThan(500);
  });
});

describe("fake phone with events (Android accessibility service)", () => {
  async function phone(platform: "android" | "ios", events: boolean) {
    const client = nextClient();
    const p = await startFakePhone({ url, rig: "rig_1", token: "tok", platform, frames: FRAMES, events, maxWaitMs: 20, log: () => {} });
    closers.push(() => p.close());
    const c = await client;
    return { p, c, hello: PhoneHello.parse(await c.next()) };
  }

  test("announces events and saveImage; answers tree_req with the frame's OCR as nodes", async () => {
    const { c, hello } = await phone("android", true);
    expect(hello.caps).toMatchObject({ events: true, saveImage: true, a11y: true });
    c.ws.send(JSON.stringify(TreeRequest.parse({ t: "tree_req", id: "t1", quietMs: 0 })));
    const tree = TreeResponse.parse(await c.next());
    expect(tree).toMatchObject({ id: "t1", settled: true, w: hello.screen.w, h: hello.screen.h });
    expect(tree.a11y.length).toBeGreaterThan(0);
    expect(tree.a11y[0]!.text).toBeTruthy();
  });

  test("wait_req hits on a node containing the text, and misses with hit:false", async () => {
    const { c } = await phone("android", true);
    c.ws.send(JSON.stringify(TreeRequest.parse({ t: "tree_req", id: "t1", quietMs: 0 })));
    const label = TreeResponse.parse(await c.next()).a11y[0]!.text!;
    c.ws.send(JSON.stringify(WaitRequest.parse({ t: "wait_req", id: "w1", text: label.toUpperCase(), quietMs: 0 })));
    expect(WaitResponse.parse(await c.next())).toMatchObject({ id: "w1", hit: true });
    c.ws.send(JSON.stringify(WaitRequest.parse({ t: "wait_req", id: "w2", text: "no such text anywhere", quietMs: 0, timeoutMs: 5000 })));
    expect(WaitResponse.parse(await c.next())).toMatchObject({ id: "w2", hit: false });
  });

  test("save_image_req saves a named screenshot", async () => {
    const { c, p } = await phone("android", true);
    c.ws.send(JSON.stringify(SaveImageRequest.parse({ t: "save_image_req", id: "s1" })));
    expect(SaveImageResponse.parse(await c.next())).toEqual({ t: "save_image", id: "s1", ok: true, name: "Screenshot_sim_1.jpg" });
    expect(p.saved).toEqual(["Screenshot_sim_1.jpg"]);
  });

  test("launch_req opens an app by label or package; later trees report it in front", async () => {
    const { c, p, hello } = await phone("android", true);
    expect(hello.caps.launch).toBe(true);
    c.ws.send(JSON.stringify(TreeRequest.parse({ t: "tree_req", id: "t0", quietMs: 0 })));
    expect(TreeResponse.parse(await c.next()).fg).toBe("com.android.launcher3");
    c.ws.send(JSON.stringify(LaunchRequest.parse({ t: "launch_req", id: "l1", name: "whatsapp" })));
    expect(LaunchResponse.parse(await c.next())).toEqual({ t: "launch", id: "l1", ok: true, pkg: "com.whatsapp", label: "WhatsApp" });
    c.ws.send(JSON.stringify(TreeRequest.parse({ t: "tree_req", id: "t1", quietMs: 0 })));
    expect(TreeResponse.parse(await c.next()).fg).toBe("com.whatsapp");
    c.ws.send(JSON.stringify(LaunchRequest.parse({ t: "launch_req", id: "l2", name: "com.android.settings" })));
    expect(LaunchResponse.parse(await c.next())).toMatchObject({ ok: true, pkg: "com.android.settings" });
    c.ws.send(JSON.stringify(LaunchRequest.parse({ t: "launch_req", id: "l3", name: "Signal" })));
    expect(LaunchResponse.parse(await c.next())).toEqual({ t: "launch", id: "l3", ok: false, err: "not_found" });
    expect(p.launched).toEqual(["com.whatsapp", "com.android.settings"]);
  });

  test("launch matching: exact before prefix before contains; a tie is ambiguous with candidates", () => {
    const apps = [{ label: "Mail", pkg: "a.mail" }, { label: "Mail Pro", pkg: "b.mail" }, { label: "Gmail", pkg: "c.gm" }, { label: "Hotmail", pkg: "d.hm" }];
    expect(matchLaunch(apps, "mail")).toEqual({ app: apps[0] });
    expect(matchLaunch(apps, "mail p")).toEqual({ app: apps[1] });
    expect(matchLaunch(apps, "ail")).toEqual({ err: "ambiguous", candidates: apps });
    expect(matchLaunch(apps, "C.GM")).toEqual({ app: apps[2] });
    expect(matchLaunch(apps, "Signal")).toEqual({ err: "not_found" });
  });

  test("without events (default, and always on iOS): no caps, tree and wait requests get tree_err no_tree", async () => {
    for (const [platform, events] of [["android", false], ["ios", true]] as const) {
      const { c, hello } = await phone(platform, events);
      expect(hello.caps).toMatchObject({ events: false, saveImage: false, a11y: false, launch: false });
      c.ws.send(JSON.stringify(WaitRequest.parse({ t: "wait_req", id: "w1", text: "x" })));
      expect(TreeError.parse(await c.next())).toEqual({ t: "tree_err", id: "w1", err: "no_tree" });
    }
  });
});
