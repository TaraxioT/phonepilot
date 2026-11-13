import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { CmdEnvelope, FrameRequest, hubErrorCode, InternalFrameResponse, MAX_JPEG_BYTES, SnapshotResponse, StoredRunEvent, UiMessage } from "@esp-auto/contracts";
import { describe, expect, it } from "vitest";
import { hubFor } from "../../src/hub/client.js";
import type { DeviceHub } from "../../src/hub/DeviceHub.js";
import { decodeBase64, encodeBase64, frameKey, isLandscape } from "../../src/hub/frames.js";
import { api, createRig, internal } from "../routes/helpers.js";
import { openBridge, openPhone, openUi, sleep, type TestSocket } from "./sockets.js";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
const ocr = [{ text: "Messages", x: 0.1, y: 0.2, w: 0.2, h: 0.03, conf: 0.98 }];
const isFrameReq = (m: Record<string, unknown>) => m.t === "frame_req";

/** Answers every frame_req with JPEG (portrait 1206×2622). */
function autoFrame(phone: TestSocket, reply?: (id: string) => unknown): void {
  phone.ws.addEventListener("message", (e) => {
    const m = JSON.parse(String(e.data)) as { t: string; id: string };
    if (m.t !== "frame_req") return;
    phone.send(reply?.(m.id) ?? { t: "frame", id: m.id, ts: Date.now(), w: 1206, h: 2622, jpegB64: encodeBase64(JPEG), ocr });
  });
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try { await p; } catch (e) { return e; }
  throw new Error("expected a rejection");
}

async function rigWithPhone(platform: "ios" | "android" = "ios") {
  const rig = await createRig(platform);
  const phone = await openPhone(rig.rigId, rig.phoneToken, platform);
  const hub = hubFor(env, rig.rigId);
  for (let i = 0; i < 100 && !(await hub.status()).phone.platform; i++) await sleep(10);
  return { rig, phone, hub };
}

describe("frames", () => {
  it("helpers: base64 round trip, landscape check, key layout", () => {
    expect(decodeBase64(encodeBase64(JPEG))).toEqual(JPEG);
    expect(isLandscape({ w: 2622, h: 1206 })).toBe(true);
    expect(isLandscape({ w: 1206, h: 2622 })).toBe(false);
    expect(frameKey("rig1", new Date("2026-11-12T10:00:00Z"), "01J0000000000000000000000X")).toBe("frames/rig1/20261112/01J0000000000000000000000X.jpg");
  });

  it("getFrame rejects with phone_offline when no phone socket", async () => {
    const rig = await createRig();
    expect(hubErrorCode(await rejection(hubFor(env, rig.rigId).getFrame({})))).toBe("phone_offline");
  });

  it("frame stored in R2 and Frame.frameKey returned", async () => {
    const { rig, phone, hub } = await rigWithPhone();
    autoFrame(phone);
    const frame = await hub.getFrame({ settleMs: 0 });
    expect(frame.frameKey).toMatch(new RegExp(`^frames/${rig.rigId}/\\d{8}/[0-9A-Z]{26}\\.jpg$`));
    expect(frame).toMatchObject({ w: 1206, h: 2622, ocr });
    expect(new Uint8Array(frame.jpeg)).toEqual(JPEG);
    const obj = await env.FRAMES.get(frame.frameKey);
    expect(obj?.httpMetadata?.contentType).toBe("image/jpeg");
    expect(new Uint8Array(await obj!.arrayBuffer())).toEqual(JPEG);
  });

  it("frame_req carries every option, defaults included", async () => {
    const { phone, hub } = await rigWithPhone();
    autoFrame(phone);
    await hub.getFrame({ maxSide: 800, ocr: false });
    expect(FrameRequest.parse(await phone.next(isFrameReq))).toMatchObject({ maxSide: 800, ocr: false, quality: 0.7, a11y: true, settleMs: 300 });
  });

  it("frame request is sent only after previous ack", async () => {
    const { rig, phone, hub } = await rigWithPhone();
    autoFrame(phone);
    const bridge = await openBridge(rig.rigId, rig.bridgeToken);
    const cmd = hub.sendCommand({ cmd: { op: "tap", x: 0.5, y: 0.5 } });
    const frame = hub.getFrame({ settleMs: 0 });
    const sent = CmdEnvelope.parse(await bridge.next((m) => m.t === "cmd"));
    await sleep(100);
    expect(phone.all(isFrameReq)).toHaveLength(0);
    bridge.send({ t: "ack", id: sent.id, ok: true, durMs: 60 });
    await cmd;
    expect((await frame).w).toBe(1206);
    expect(phone.all(isFrameReq)).toHaveLength(1);
  });

  it("frame_err not_broadcasting → rejects phone_offline", async () => {
    const { phone, hub } = await rigWithPhone();
    autoFrame(phone, (id) => ({ t: "frame_err", id, err: "not_broadcasting" }));
    expect(hubErrorCode(await rejection(hub.getFrame({})))).toBe("phone_offline");
  });

  it("frame_err too_large → rejects internal", async () => {
    const { phone, hub } = await rigWithPhone();
    autoFrame(phone, (id) => ({ t: "frame_err", id, err: "too_large" }));
    expect(hubErrorCode(await rejection(hub.getFrame({})))).toBe("internal");
  });

  it("frame timeout base + settleMs → phone_offline", async () => {
    const { hub } = await rigWithPhone();
    await runInDurableObject(hub, (h: DeviceHub) => { h.frameBaseMs = 100; });
    const started = Date.now();
    expect(hubErrorCode(await rejection(hub.getFrame({ settleMs: 200 })))).toBe("phone_offline");
    expect(Date.now() - started).toBeGreaterThanOrEqual(290);
  });

  it("phone disconnecting while a frame is pending → phone_offline", async () => {
    const { phone, hub } = await rigWithPhone();
    const p = hub.getFrame({});
    await phone.next(isFrameReq);
    phone.ws.close(1000, "bye");
    expect(hubErrorCode(await rejection(p))).toBe("phone_offline");
  });

  it("getFrame with runId appends a 'frame' RunEvent", async () => {
    const { rig, phone, hub } = await rigWithPhone();
    autoFrame(phone);
    const ui = await openUi(rig.rigId);
    const frame = await hub.getFrame({ runId: "run-f", settleMs: 0 });
    const ev = StoredRunEvent.parse((await ui.next<{ event: unknown }>((m) => m.t === "event")).event);
    expect(ev).toMatchObject({ runId: "run-f", event: { type: "frame", frameKey: frame.frameKey, w: 1206, h: 2622 } });
  });

  it("getFrame works while paused", async () => {
    const { phone, hub } = await rigWithPhone();
    autoFrame(phone);
    await hub.stop();
    expect((await hub.getFrame({ settleMs: 0 })).w).toBe(1206);
  });

  it("POST /internal/rigs/:id/frame returns FrameMeta and the JPEG as base64", async () => {
    const { rig, phone } = await rigWithPhone();
    autoFrame(phone);
    const res = await internal(`/internal/rigs/${rig.rigId}/frame`, { method: "POST", body: JSON.stringify({ settleMs: 0, runId: "r" }) });
    expect(res.status).toBe(200);
    const body = InternalFrameResponse.parse(await res.json());
    expect(decodeBase64(body.jpegB64)).toEqual(JPEG);
    expect(body.frame).toMatchObject({ w: 1206, h: 2622, ocr });
    expect(body.frame).not.toHaveProperty("jpeg");
  });

  /** 400 Android-sized accessibility nodes, about 200 bytes each as JSON. */
  const nodes = Array.from({ length: 400 }, (_, i) => ({ id: `n${i}`, text: `Row ${i}: a fairly long list item label`, desc: `button ${i}`,
    cls: "android.widget.TextView", clickable: i % 3 === 0, editable: i % 50 === 0, x: (i % 10) / 10, y: (i % 40) / 40, w: 0.1, h: 0.025 }));
  const richFrame = (id: string, jpeg = JPEG) =>
    ({ t: "frame", id, ts: Date.now(), w: 1206, h: 2622, jpegB64: encodeBase64(jpeg), ocr: [], a11y: nodes, fg: "com.example.bank", hidden: true });

  it("frame_req asks for the accessibility tree by default", async () => {
    const { phone, hub } = await rigWithPhone();
    autoFrame(phone);
    await hub.getFrame({ settleMs: 0 });
    expect(FrameRequest.parse(phone.all(isFrameReq)[0]).a11y).toBe(true);
  });

  it("fg, hidden and 400 a11y nodes reach getFrame, /internal frame and the UI snapshot", async () => {
    const { rig, phone, hub } = await rigWithPhone("android");
    autoFrame(phone, (id) => richFrame(id));

    const frame = await hub.getFrame({ settleMs: 0 });
    expect(frame.fg).toBe("com.example.bank");
    expect(frame.hidden).toBe(true);
    expect(frame.a11y).toEqual(nodes);

    const res = await internal(`/internal/rigs/${rig.rigId}/frame`, { method: "POST", body: JSON.stringify({ settleMs: 0 }) });
    expect(res.status).toBe(200);
    const body = InternalFrameResponse.parse(await res.json());
    expect(body.frame).toMatchObject({ fg: "com.example.bank", hidden: true });
    expect(body.frame.a11y).toEqual(nodes);

    const snap = await api(`/api/rigs/${rig.rigId}/snapshot`, { method: "POST" });
    expect(snap.status).toBe(200);
    const { frame: meta } = SnapshotResponse.parse(await snap.json());
    expect(meta).toMatchObject({ fg: "com.example.bank", hidden: true });
    expect(meta.a11y).toHaveLength(400);
  });

  it("fg and hidden are left out when the phone doesn't send them", async () => {
    const { phone, hub } = await rigWithPhone();
    autoFrame(phone);
    const frame = await hub.getFrame({ settleMs: 0 });
    expect(frame).not.toHaveProperty("fg");
    expect(frame).not.toHaveProperty("hidden");
    expect(frame).not.toHaveProperty("a11y");
  });

  it("a max-size JPEG with 400 a11y nodes fits through the phone socket and RPC", async () => {
    const { rig, phone, hub } = await rigWithPhone("android");
    const big = new Uint8Array(MAX_JPEG_BYTES);
    big.set([0xff, 0xd8]);
    big.set([0xff, 0xd9], big.length - 2);
    const msg = richFrame("x", big);
    // The phone → hub message stays far below the 32 MiB WebSocket and RPC limits.
    expect(JSON.stringify(msg).length).toBeLessThan(1024 * 1024);
    autoFrame(phone, (id) => richFrame(id, big));
    const frame = await hub.getFrame({ settleMs: 0 });
    expect(frame.jpeg.byteLength).toBe(MAX_JPEG_BYTES);
    expect(frame.a11y).toHaveLength(400);
    const res = await internal(`/internal/rigs/${rig.rigId}/frame`, { method: "POST", body: JSON.stringify({ settleMs: 0 }) });
    expect(InternalFrameResponse.parse(await res.json()).frame.a11y).toHaveLength(400);
  });
});

describe("clipboard", () => {
  it("setClipboard on ios rig → unsupported_on_platform", async () => {
    const { hub } = await rigWithPhone("ios");
    expect(hubErrorCode(await rejection(hub.setClipboard("héllo")))).toBe("unsupported_on_platform");
  });

  it("setClipboard on android sends clipboard_set and waits for the phone's ack", async () => {
    const { phone, hub } = await rigWithPhone("android");
    phone.ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data)) as { t: string; id: string };
      if (m.t === "clipboard_set") phone.send({ t: "ack", id: m.id, ok: true });
    });
    await hub.setClipboard("héllo wörld");
    expect(await phone.next((m) => m.t === "clipboard_set")).toMatchObject({ text: "héllo wörld" });
  });

  it("setClipboard with no phone → phone_offline", async () => {
    const rig = await createRig("android");
    expect(hubErrorCode(await rejection(hubFor(env, rig.rigId).setClipboard("x")))).toBe("phone_offline");
  });

  it("POST /internal/rigs/:id/clipboard → 204, ios → 422", async () => {
    const { rig, phone } = await rigWithPhone("android");
    phone.ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data)) as { t: string; id: string };
      if (m.t === "clipboard_set") phone.send({ t: "ack", id: m.id, ok: true });
    });
    const res = await internal(`/internal/rigs/${rig.rigId}/clipboard`, { method: "POST", body: JSON.stringify({ text: "hi" }) });
    expect(res.status).toBe(204);
    const ios = await createRig("ios");
    const res2 = await internal(`/internal/rigs/${ios.rigId}/clipboard`, { method: "POST", body: JSON.stringify({ text: "hi" }) });
    expect(res2.status).toBe(422);
  });
});
