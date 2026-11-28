import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { CmdEnvelope, DeviceAck, hubErrorCode, RigStatus, StoredRunEvent, UiMessage } from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import { insertRun } from "../../src/db.js";
import { hubFor } from "../../src/hub/client.js";
import type { DeviceHub } from "../../src/hub/DeviceHub.js";
import { ackTimeoutMs } from "../../src/hub/pending.js";
import { createRig } from "../routes/helpers.js";
import { autoAck, bridgeHello, openBridge, openUi, sleep } from "./sockets.js";

const tap = { op: "tap", x: 0.5, y: 0.5 } as const;
const isCmd = (m: Record<string, unknown>) => m.t === "cmd";

async function rigWithBridge() {
  const rig = await createRig();
  const bridge = await openBridge(rig.rigId, rig.bridgeToken);
  const hub = hubFor(env, rig.rigId);
  await waitFor(async () => (await hub.status()).bridge.fw === "0.2.0");
  return { rig, bridge, hub };
}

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

describe("DeviceHub commands", () => {
  it("sendCommand forwards a CmdEnvelope and resolves on matching ack", async () => {
    const { bridge, hub } = await rigWithBridge();
    const result = hub.sendCommand({ cmd: tap });
    const env1 = CmdEnvelope.parse(await bridge.next(isCmd));
    expect(env1.cmd).toEqual({ op: "tap", x: 0.5, y: 0.5, holdMs: 60 }); // defaults filled in on the wire
    bridge.send({ t: "ack", id: "01J0000000000000000000000X", ok: true, durMs: 1 }); // unrelated id is ignored
    bridge.send({ t: "ack", id: env1.id, ok: true, durMs: 61 });
    expect(DeviceAck.parse(await result)).toEqual({ t: "ack", id: env1.id, ok: true, durMs: 61 });
  });

  it("an ack with ok:false resolves (it is not a HubError)", async () => {
    const { bridge, hub } = await rigWithBridge();
    autoAck(bridge, () => "ble_disconnected");
    expect(await hub.sendCommand({ cmd: tap })).toMatchObject({ ok: false, err: "ble_disconnected" });
  });

  it("invalid command → bad_request", async () => {
    const { hub } = await rigWithBridge();
    expect(hubErrorCode(await rejection(hub.sendCommand({ cmd: { op: "tap", x: 2, y: 0 } })))).toBe("bad_request");
  });

  it("commands are serialized: second is not sent before first ack", async () => {
    const { bridge, hub } = await rigWithBridge();
    const first = hub.sendCommand({ cmd: tap });
    const second = hub.sendCommand({ cmd: { op: "key", key: "ENTER" } });
    const c1 = CmdEnvelope.parse(await bridge.next(isCmd));
    await sleep(100);
    expect(bridge.all(isCmd)).toHaveLength(1);
    bridge.send({ t: "ack", id: c1.id, ok: true, durMs: 1 });
    await first;
    const c2 = CmdEnvelope.parse(await bridge.next(isCmd));
    expect(c2.cmd.op).toBe("key");
    bridge.send({ t: "ack", id: c2.id, ok: true, durMs: 1 });
    expect((await second).id).toBe(c2.id);
  });

  it("ack timeout = 5000 + durationMs", () => {
    expect(ackTimeoutMs({ op: "swipe", x1: 0, y1: 0, x2: 1, y2: 1, durationMs: 1000, steps: 20 })).toBe(6000);
    expect(ackTimeoutMs({ op: "long_press", x: 0, y: 0, holdMs: 800 })).toBe(5800);
    expect(ackTimeoutMs({ op: "type", text: "abcd", charDelayMs: 25 })).toBe(5100);
    expect(ackTimeoutMs({ op: "key", key: "A", mods: [] })).toBe(5000);
  });

  it("no ack within base + durationMs → rejects with timeout, and the queue moves on once a bridge reconnects", async () => {
    const { rig, hub } = await rigWithBridge();
    await runInDurableObject(hub, (h: DeviceHub) => { h.ackBaseMs = 100; });
    const started = Date.now();
    const e = await rejection(hub.sendCommand({ cmd: { op: "swipe", x1: 0.1, y1: 0.8, x2: 0.1, y2: 0.2, durationMs: 200 } }));
    const elapsed = Date.now() - started;
    expect(hubErrorCode(e)).toBe("timeout");
    expect(elapsed).toBeGreaterThanOrEqual(290);
    expect(elapsed).toBeLessThan(2000);
    // The silent bridge was dropped (liveness.test.ts); a fresh connection carries the next command.
    const bridge2 = await openBridge(rig.rigId, rig.bridgeToken);
    autoAck(bridge2);
    await waitFor(async () => (await hub.status()).bridge.online);
    expect((await hub.sendCommand({ cmd: tap })).ok).toBe(true);
  });

  it("bridge offline → rejects with bridge_offline", async () => {
    const rig = await createRig();
    expect(hubErrorCode(await rejection(hubFor(env, rig.rigId).sendCommand({ cmd: tap })))).toBe("bridge_offline");
  });

  it("bridge disconnecting mid-command → bridge_offline", async () => {
    const { bridge, hub } = await rigWithBridge();
    const p = hub.sendCommand({ cmd: tap });
    await bridge.next(isCmd);
    bridge.ws.close(1000, "bye");
    expect(hubErrorCode(await rejection(p))).toBe("bridge_offline");
  });

  it("paused rig rejects with paused; resume clears it", async () => {
    const { bridge, hub } = await rigWithBridge();
    autoAck(bridge);
    await hub.stop();
    expect(hubErrorCode(await rejection(hub.sendCommand({ cmd: tap })))).toBe("paused");
    const status = await hub.resume();
    expect(status.paused).toBe(false);
    expect((await hub.sendCommand({ cmd: tap })).ok).toBe(true);
  });

  it("stop sends release_all and sets paused", async () => {
    const { bridge, hub } = await rigWithBridge();
    const status = await hub.stop();
    expect(status.paused).toBe(true);
    const cmd = CmdEnvelope.parse(await bridge.next(isCmd));
    expect(cmd.cmd).toEqual({ op: "release_all" });
    expect((await hub.status()).paused).toBe(true);
  });

  it("stop jumps the queue: release_all goes out while a command waits for its ack, queued commands then fail paused", async () => {
    const { bridge, hub } = await rigWithBridge();
    const first = hub.sendCommand({ cmd: tap });
    const queued = hub.sendCommand({ cmd: tap });
    const c1 = CmdEnvelope.parse(await bridge.next(isCmd));
    await hub.stop();
    expect(CmdEnvelope.parse(await bridge.next(isCmd)).cmd.op).toBe("release_all");
    bridge.send({ t: "ack", id: c1.id, ok: true, durMs: 1 });
    expect((await first).ok).toBe(true);
    expect(hubErrorCode(await rejection(queued))).toBe("paused");
  });

  it("more than 10 commands per second → busy", async () => {
    const { bridge, hub } = await rigWithBridge();
    autoAck(bridge);
    const results = await Promise.allSettled(Array.from({ length: 11 }, () => hub.sendCommand({ cmd: tap })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(10);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(hubErrorCode(rejected.reason)).toBe("busy");
  });

  it("command with runId appends a 'command' RunEvent and pushes it to ui sockets", async () => {
    const { rig, bridge, hub } = await rigWithBridge();
    autoAck(bridge);
    const ui = await openUi(rig.rigId);
    expect(UiMessage.parse(await ui.next()).t).toBe("status"); // initial RigStatus
    const ack = await hub.sendCommand({ cmd: tap, runId: "run-1" });
    const pushed = StoredRunEvent.parse((await ui.next<{ event: unknown }>((m) => m.t === "event")).event);
    expect(pushed).toMatchObject({ runId: "run-1", seq: 1, event: { type: "command", cmd: { op: "tap" }, ack } });
    await hub.sendCommand({ cmd: tap, runId: "run-1" });
    const rows = await env.DB.prepare("SELECT seq, json FROM run_events WHERE run_id = 'run-1' ORDER BY seq").all<{ seq: number; json: string }>();
    expect(rows.results.map((r) => r.seq)).toEqual([1, 2]);
    for (const m of ui.messages) UiMessage.parse(m); // only UiMessage envelopes, never bare RigStatus / StoredRunEvent
    expect(JSON.parse(rows.results[0]!.json)).toMatchObject({ type: "command", ack: { ok: true } });
  });

  it("second bridge connection replaces the first (old socket closed 4000)", async () => {
    const { rig, bridge, hub } = await rigWithBridge();
    const second = await openBridge(rig.rigId, rig.bridgeToken, false);
    second.send(bridgeHello(rig.rigId, { fw: "2.0.0" }));
    expect((await bridge.closed).code).toBe(4000);
    autoAck(second);
    await waitFor(async () => (await hub.status()).bridge.fw === "2.0.0");
    expect((await hub.status()).bridge.online).toBe(true);
    expect((await hub.sendCommand({ cmd: tap })).ok).toBe(true);
  });

  it("status reflects hello: fw, mode, bleConnected, lastSeen", async () => {
    const before = Date.now();
    const { rig, bridge, hub } = await rigWithBridge();
    const s = RigStatus.parse(await hub.status());
    expect(s).toMatchObject({ rigId: rig.rigId, paused: false, activeRunId: null,
      bridge: { online: true, fw: "0.2.0", mode: "abs_mouse", bleConnected: true }, phone: { online: false } });
    expect(s.bridge.lastSeen).toBeGreaterThanOrEqual(before);
    bridge.send({ t: "evt", kind: "ble_disconnected" });
    await waitFor(async () => !(await hub.status()).bridge.bleConnected);
    bridge.send({ t: "evt", kind: "mode_changed", detail: "rel_mouse" });
    await waitFor(async () => (await hub.status()).bridge.mode === "rel_mouse");
    bridge.ws.close(1000, "bye");
    await waitFor(async () => !(await hub.status()).bridge.online);
  });

  it("ui socket gets RigStatus on connect and on changes", async () => {
    const { rig, hub } = await rigWithBridge();
    const ui = await openUi(rig.rigId);
    expect(UiMessage.parse(await ui.next())).toMatchObject({ t: "status", status: { rigId: rig.rigId, bridge: { online: true } } });
    await hub.stop();
    expect(await ui.next((m) => m.t === "status" && (m.status as { paused: boolean }).paused)).toMatchObject({ status: { rigId: rig.rigId } });
  });

  it("claimRun is exclusive until released", async () => {
    const { hub } = await rigWithBridge();
    expect(await hub.claimRun("a")).toBe(true);
    expect(await hub.claimRun("b")).toBe(false);
    await hub.releaseRun("b");
    expect((await hub.status()).activeRunId).toBe("a");
    await hub.releaseRun("a");
    expect(await hub.claimRun("b")).toBe(true);
  });

  it("claimRun takes over from a run that already ended, never from a live or not-yet-stored one", async () => {
    const { rig, hub } = await rigWithBridge();
    const row = (id: string, status: "running" | "failed") => insertRun(env.DB, { id, rigId: rig.rigId, kind: "agent", status, prompt: "p",
      recipeId: null, recipeVersion: null, summary: null, startedAt: Date.now(), endedAt: status === "failed" ? Date.now() : null });
    await row("dead", "failed");
    await row("live", "running");
    expect(await hub.claimRun("dead")).toBe(true);
    expect(await hub.claimRun("next")).toBe(true); // "dead" ended without releasing the rig
    expect((await hub.status()).activeRunId).toBe("next");
    await hub.releaseRun("next");
    expect(await hub.claimRun("live")).toBe(true);
    expect(await hub.claimRun("other")).toBe(false); // a running run keeps the rig
    await hub.releaseRun("live");
    expect(await hub.claimRun("unstored")).toBe(true);
    expect(await hub.claimRun("other")).toBe(false); // no row yet: the run is still starting
  });

  it("bridge socket with a wrong token is refused", async () => {
    const rig = await createRig();
    await expect(openBridge(rig.rigId, rig.phoneToken)).rejects.toThrow(/401/);
  });
});
