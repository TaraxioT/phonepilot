// "Use it here": set_mode across kinds (fw 0.2.0 path kept), select_phone on fw ≥ 0.3.0, the 409 for same-kind switching
// on older firmware, busy during a run; the Clicker's `ui` command (fw ≥ 0.3.0 only, ≤ 2/s); clickerConnected.
import { env } from "cloudflare:workers";
import { ApiError, CmdEnvelope, PhoneSummary, RigStatus } from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import { getClicker, insertRun, newRunId } from "../../src/db.js";
import { hubFor } from "../../src/hub/client.js";
import { SAME_KIND_TEXT } from "../../src/hub/DeviceHub.js";
import { autoAck, bridgeHello, openBridge, sleep, type TestSocket } from "../hub/sockets.js";
import { api, createRig } from "../routes/helpers.js";
import { addClicker, apiPost, appPost, isCmd, linkedPhone, summary, waitFor } from "./helpers.js";

const use = (phoneId: string) => apiPost(`/api/phones/${phoneId}/use-clicker`);
const cmdOf = (m: Record<string, unknown>) => CmdEnvelope.parse(m).cmd;
const uis = (bridge: TestSocket) => bridge.all(isCmd("ui")).map(cmdOf) as Extract<ReturnType<typeof cmdOf>, { op: "ui" }>[];

describe("Use it here", () => {
  it("across kinds on fw 0.2.0: set_mode only (no select_phone, no ui ever)", async () => {
    const c = await addClicker();
    const iphone = await linkedPhone(c.clickerId, "ios", "iPhone");
    const iqoo = await linkedPhone(c.clickerId, "android", "iQOO");
    const bridge = await openBridge(c.clickerId, c.bridgeToken, { mode: "touch" });
    autoAck(bridge);
    const res = await use(iphone.phoneId);
    expect(res.status).toBe(200);
    // Served now (still "pending": its Bluetooth link never came up in this test).
    expect(PhoneSummary.parse(await res.json()).clicker.state).toBe("pending");
    expect(cmdOf(await bridge.next(isCmd("set_mode")))).toEqual({ op: "set_mode", mode: "abs_mouse" });
    expect((await env.DB.prepare("SELECT platform, active_phone_id FROM rigs WHERE id = ?").bind(c.clickerId).first()))
      .toEqual({ platform: "ios", active_phone_id: iphone.phoneId });
    // The restarted Clicker says hello in the new mode; nothing more is sent to 0.2.0.
    bridge.send(bridgeHello(c.clickerId, { mode: "abs_mouse" }));
    expect((await use(iqoo.phoneId)).status).toBe(200);
    expect(cmdOf(await bridge.next(isCmd("set_mode")))).toEqual({ op: "set_mode", mode: "touch" });
    await sleep(100);
    expect(bridge.all(isCmd("select_phone"))).toHaveLength(0);
    expect(bridge.all(isCmd("ui"))).toHaveLength(0);
    bridge.ws.close();
  });

  it("same kind on fw 0.2.0 → 409 with the update text; nothing changes", async () => {
    const c = await addClicker();
    const a = await linkedPhone(c.clickerId, "android", "iQOO");
    const b = await linkedPhone(c.clickerId, "android", "Pixel");
    const bridge = await openBridge(c.clickerId, c.bridgeToken, { mode: "touch" });
    autoAck(bridge);
    const res = await use(a.phoneId);
    expect(res.status).toBe(409);
    expect(ApiError.parse(await res.json())).toEqual({ error: "conflict",
      detail: "Update the Phonepilot Keyboard to 0.3.0 to switch between two iPhones (or two Android phones)." });
    expect(SAME_KIND_TEXT).toBe("Update the Phonepilot Keyboard to 0.3.0 to switch between two iPhones (or two Android phones).");
    expect((await getClicker(env.DB, c.clickerId))!.activePhoneId).toBe(b.phoneId);
    // The phone app and the legacy route get the same answer.
    expect((await appPost("/app/use-clicker", a.phoneToken)).status).toBe(409);
    const legacy = await apiPost(`/api/rigs/${c.clickerId}/active-phone`, { phoneId: a.phoneId });
    expect(ApiError.parse(await legacy.json())).toMatchObject({ error: "conflict", detail: SAME_KIND_TEXT });
    await sleep(50);
    expect(bridge.all((m) => m.t === "cmd")).toHaveLength(0);
    bridge.ws.close();
  });

  it("same kind on fw 0.3.0 → select_phone for the phone; a hello whose activePhone differs gets it again", async () => {
    const c = await addClicker();
    const a = await linkedPhone(c.clickerId, "android", "iQOO");
    const b = await linkedPhone(c.clickerId, "android", "Pixel");
    const bridge = await openBridge(c.clickerId, c.bridgeToken, { fw: "0.3.0", mode: "touch", activePhone: b.phoneId });
    autoAck(bridge);
    await waitFor(async () => (await hubFor(env, c.clickerId).status()).bridge.fw === "0.3.0");
    expect(bridge.all(isCmd("select_phone"))).toHaveLength(0); // it already serves b

    expect((await use(a.phoneId)).status).toBe(200);
    expect(cmdOf(await bridge.next(isCmd("select_phone")))).toMatchObject({ op: "select_phone", phoneId: a.phoneId, keep: expect.arrayContaining([a.phoneId]) });
    expect(bridge.all(isCmd("set_mode"))).toHaveLength(0);

    // A new connection that still reports b is told again; one that reports a is left alone.
    const next = await openBridge(c.clickerId, c.bridgeToken, { fw: "0.3.0", mode: "touch", activePhone: b.phoneId });
    autoAck(next);
    expect(cmdOf(await next.next(isCmd("select_phone")))).toMatchObject({ op: "select_phone", phoneId: a.phoneId, keep: expect.arrayContaining([a.phoneId]) });
    const third = await openBridge(c.clickerId, c.bridgeToken, { fw: "0.3.0", mode: "touch", activePhone: a.phoneId });
    autoAck(third);
    await sleep(100);
    expect(third.all(isCmd("select_phone"))).toHaveLength(0);
    third.ws.close();
  });

  it("across kinds on fw 0.3.0: set_mode first; select_phone after the Clicker comes back in the right mode", async () => {
    const c = await addClicker();
    const iqoo = await linkedPhone(c.clickerId, "android", "iQOO");
    const iphone = await linkedPhone(c.clickerId, "ios", "iPhone");
    const bridge = await openBridge(c.clickerId, c.bridgeToken, { fw: "0.3.0", mode: "abs_mouse", activePhone: iphone.phoneId });
    autoAck(bridge);
    await waitFor(async () => (await hubFor(env, c.clickerId).status()).bridge.fw === "0.3.0");
    expect((await use(iqoo.phoneId)).status).toBe(200);
    expect(cmdOf(await bridge.next(isCmd("set_mode")))).toEqual({ op: "set_mode", mode: "touch" });
    await sleep(50);
    expect(bridge.all(isCmd("select_phone"))).toHaveLength(0);
    // The Clicker restarts in touch mode and reconnects.
    bridge.ws.close(1000, "restart");
    const back = await openBridge(c.clickerId, c.bridgeToken, { fw: "0.3.0", mode: "touch", activePhone: iphone.phoneId });
    autoAck(back);
    expect(cmdOf(await back.next(isCmd("select_phone")))).toMatchObject({ op: "select_phone", phoneId: iqoo.phoneId, keep: expect.arrayContaining([iqoo.phoneId]) });
    expect(back.all(isCmd("set_mode"))).toHaveLength(0);
    back.ws.close();
  });

  it("busy (409) while a run holds the Clicker; needs_clicker for a phone without one; 404 for an unknown phone", async () => {
    const c = await addClicker();
    const a = await linkedPhone(c.clickerId, "ios");
    const b = await linkedPhone(c.clickerId, "android");
    const hub = hubFor(env, c.clickerId);
    expect(await hub.claimRun("run_use_busy")).toBe(true);
    const res = await use(a.phoneId);
    expect(res.status).toBe(409);
    expect(ApiError.parse(await res.json()).error).toBe("busy");
    expect((await getClicker(env.DB, c.clickerId))!.activePhoneId).toBe(b.phoneId);
    await hub.releaseRun("run_use_busy");
    expect((await use(a.phoneId)).status).toBe(200);
    const solo = await linkedPhone(null, "android");
    expect(ApiError.parse(await (await use(solo.phoneId)).json()).error).toBe("needs_clicker");
    expect((await use("ph_nope")).status).toBe(404);
  });

  it("a phone that never said hello on this Clicker can't be switched to (its kind is unknown), but can be attached", async () => {
    const rig = await createRig("android", "board");
    const added = await apiPost("/api/phones");
    const { phoneId } = (await added.json()) as { phoneId: string };
    // Attach (the phone is setting up Bluetooth) is allowed and serves it.
    expect((await apiPost(`/api/phones/${phoneId}/attach`, { clickerId: rig.rigId })).status).toBe(200);
    // Back to the first phone (it never connected either, but it was the served phone before: also refused).
    const res = await use(`ph_${rig.rigId}`);
    expect(res.status).toBe(400);
    expect(ApiError.parse(await res.json()).detail).toMatch(/hasn't connected yet/);
  });
});

describe("the ui command (fw ≥ 0.3.0 only)", () => {
  it("hello → ui with the served phone's name; a run's events → working with task and step, then done; ≤ 2/s, latest wins", async () => {
    const c = await addClicker();
    const p = await linkedPhone(c.clickerId, "android", "Zoë’s iQOO 📱");
    const bridge = await openBridge(c.clickerId, c.bridgeToken, { fw: "0.3.0", mode: "touch", activePhone: p.phoneId });
    autoAck(bridge);
    expect(cmdOf(await bridge.next(isCmd("ui")))).toEqual({ op: "ui", phone: "Zoe's iQOO", phoneId: p.phoneId, run: "idle" });

    const hub = hubFor(env, c.clickerId);
    const runId = newRunId();
    expect(await hub.claimRun(runId)).toBe(true);
    await insertRun(env.DB, { id: runId, rigId: c.clickerId, kind: "agent", status: "queued", prompt: "Send the latest photo to Mum on WhatsApp",
      recipeId: null, recipeVersion: null, summary: null, startedAt: Date.now(), endedAt: null, phoneId: p.phoneId, phoneName: "Zoë" });
    await sleep(UI_GAP);
    const before = uis(bridge).length;
    const t0 = Date.now();
    await hub.appendRunEvent(runId, { type: "status", status: "running" });
    for (let i = 0; i < 8; i++) await hub.appendRunEvent(runId, { type: "action", action: { op: "system", action: "home" }, ok: true });
    const burst = Date.now() - t0;
    await sleep(UI_GAP + 100);
    const sent = uis(bridge).slice(before);
    // ≤ 2 per second over the burst plus the trailing flush, and the last one carries the latest step.
    expect(sent.length).toBeLessThanOrEqual(Math.ceil((burst + UI_GAP) / UI_GAP) + 1);
    expect(sent.length).toBeLessThan(9);
    expect(sent.at(-1)).toEqual({ op: "ui", phone: "Zoe's iQOO", phoneId: p.phoneId, run: "working", task: "Send the latest photo to Mum on WhatsApp", step: 8 });

    await hub.appendRunEvent(runId, { type: "done", outcome: "succeeded", summary: "Sent" });
    await waitFor(() => uis(bridge).at(-1)?.run === "done", 2000);
    expect(uis(bridge).at(-1)).toMatchObject({ run: "done", step: 8 });
    bridge.ws.close();
  });

  it("a phone switch or rename pushes the new name", async () => {
    const c = await addClicker();
    const a = await linkedPhone(c.clickerId, "android", "iQOO");
    const b = await linkedPhone(c.clickerId, "android", "Pixel");
    const bridge = await openBridge(c.clickerId, c.bridgeToken, { fw: "0.3.0", mode: "touch", activePhone: b.phoneId });
    autoAck(bridge);
    expect(cmdOf(await bridge.next(isCmd("ui")))).toMatchObject({ phone: "Pixel" });
    await sleep(UI_GAP);
    expect((await use(a.phoneId)).status).toBe(200);
    await waitFor(() => uis(bridge).at(-1)?.phone === "iQOO", 2000);
    await sleep(UI_GAP);
    await api(`/api/phones/${a.phoneId}`, { method: "PATCH", body: JSON.stringify({ name: "Work iQOO" }) });
    await waitFor(() => uis(bridge).at(-1)?.phone === "Work iQOO", 2000);
    bridge.ws.close();
  });

  it("never sent to fw 0.2.0, also not by hand; fw 0.3.0 accepts select_phone/ui/set_hw by hand", async () => {
    const old = await addClicker();
    const p = await linkedPhone(old.clickerId, "android");
    const bridge = await openBridge(old.clickerId, old.bridgeToken, { mode: "touch" });
    autoAck(bridge);
    const hub = hubFor(env, old.clickerId);
    const runId = newRunId();
    expect(await hub.claimRun(runId)).toBe(true);
    await hub.appendRunEvent(runId, { type: "status", status: "running" });
    await hub.appendRunEvent(runId, { type: "done", outcome: "succeeded", summary: "ok" });
    for (const cmd of [{ op: "ui", phone: "x", run: "idle" }, { op: "select_phone", phoneId: p.phoneId }, { op: "set_hw", screen: false }]) {
      const res = await apiPost(`/api/rigs/${old.clickerId}/command`, { cmd });
      expect(res.status).toBe(422);
      expect(ApiError.parse(await res.json()).error).toBe("unsupported_on_platform");
    }
    await sleep(UI_GAP + 100);
    expect(bridge.all(isCmd("ui"))).toHaveLength(0);
    expect(bridge.all(isCmd("select_phone"))).toHaveLength(0);
    bridge.ws.close();

    const fresh = await addClicker();
    const q = await linkedPhone(fresh.clickerId, "android");
    const nb = await openBridge(fresh.clickerId, fresh.bridgeToken, { fw: "0.3.0", mode: "touch", activePhone: q.phoneId });
    autoAck(nb);
    const ok = await apiPost(`/api/phones/${q.phoneId}/command`, { cmd: { op: "set_hw", led: "ws2812", ledPin: 16 } });
    expect(ok.status).toBe(200);
    expect(cmdOf(await nb.next(isCmd("set_hw")))).toEqual({ op: "set_hw", led: "ws2812", ledPin: 16 });
    nb.ws.close();
  });
});

describe("clickerConnected", () => {
  it("active + online + Bluetooth + the phone's mode; on fw 0.3.0 also the reported peer", async () => {
    const c = await addClicker();
    const a = await linkedPhone(c.clickerId, "android", "iQOO");
    const b = await linkedPhone(c.clickerId, "ios", "iPhone");
    const hub = hubFor(env, c.clickerId);
    const connected = async (id: string) => (await hub.status()).phones!.find((x) => x.id === id)!.clickerConnected === true;
    // b is served (attached last), iPhone → abs_mouse.
    const bridge = await openBridge(c.clickerId, c.bridgeToken, { mode: "touch", bleConnected: true });
    autoAck(bridge);
    await bridge.next(isCmd("set_mode")); // the hub moves it to abs_mouse; until the hello confirms, status shows the accepted mode
    bridge.send(bridgeHello(c.clickerId, { mode: "touch", bleConnected: true }));
    await waitFor(async () => (await hub.status()).bridge.mode === "touch");
    expect(await connected(b.phoneId)).toBe(false); // wrong mode
    bridge.send(bridgeHello(c.clickerId, { mode: "abs_mouse", bleConnected: false }));
    await waitFor(async () => (await hub.status()).bridge.mode === "abs_mouse");
    expect(await connected(b.phoneId)).toBe(false); // not connected over Bluetooth
    bridge.send({ t: "evt", kind: "ble_connected" });
    await waitFor(async () => connected(b.phoneId));
    expect(await connected(a.phoneId)).toBe(false); // not the served phone
    expect((await summary(b.phoneId)).clicker).toMatchObject({ state: "here", connected: true });

    // fw 0.3.0: a peer the Clicker reports as another phone means this one isn't connected.
    bridge.send(bridgeHello(c.clickerId, { fw: "0.3.0", mode: "abs_mouse", bleConnected: true, activePhone: b.phoneId, peerPhone: a.phoneId }));
    await waitFor(async () => !(await connected(b.phoneId)));
    bridge.send(bridgeHello(c.clickerId, { fw: "0.3.0", mode: "abs_mouse", bleConnected: true, activePhone: b.phoneId, peerPhone: b.phoneId }));
    await waitFor(async () => connected(b.phoneId));
    // /app/status tells the iPhone it's connected (iOS can't see HID devices itself).
    const st = RigStatus.parse(await (await appPost("/app/use-clicker", b.phoneToken)).json());
    expect(st.phones!.find((x) => x.id === st.you)!.clickerConnected).toBe(true);
    bridge.ws.close();
  });
});

/** The ui throttle interval, plus a little slack for the DO's timer. */
const UI_GAP = 550;
