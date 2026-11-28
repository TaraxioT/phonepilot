import { RUNNER_HEARTBEAT_MS, RunnerToWorker, type StartAgentRun } from "@phonepilot/contracts";
import startFixture from "@phonepilot/contracts/fixtures/StartAgentRun.agent.json" with { type: "json" };
import byPhoneFixture from "@phonepilot/contracts/fixtures/StartAgentRun.by_phone.json" with { type: "json" };
import { describe, expect, it } from "vitest";
import { backoffDelay, HANDSHAKE_TIMEOUT_MS, phoneKeyOf, phoneLabelOf, RunnerClient, runnerSocketUrl, type Timers, type WsLike } from "../src/runnerClient.js";

class FakeTimers implements Timers {
  now = 0;
  private seq = 0;
  private readonly tasks = new Map<number, { at: number; fn: () => void; every?: number }>();
  setTimeout(fn: () => void, ms: number) {
    const id = ++this.seq;
    this.tasks.set(id, { at: this.now + ms, fn });
    return id;
  }
  setInterval(fn: () => void, ms: number) {
    const id = ++this.seq;
    this.tasks.set(id, { at: this.now + ms, fn, every: ms });
    return id;
  }
  clearTimeout(h: unknown) {
    this.tasks.delete(h as number);
  }
  clearInterval(h: unknown) {
    this.tasks.delete(h as number);
  }
  get pending() {
    return [...this.tasks.values()].map((t) => ({ in: t.at - this.now, every: t.every }));
  }
  advance(ms: number) {
    const end = this.now + ms;
    for (;;) {
      const next = [...this.tasks].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      const [id, t] = next;
      this.now = t.at;
      if (t.every) t.at += t.every;
      else this.tasks.delete(id);
      t.fn();
    }
    this.now = end;
  }
}

class FakeWs implements WsLike {
  readyState = 0;
  sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;
  onopen: WsLike["onopen"] = null;
  onmessage: WsLike["onmessage"] = null;
  onclose: WsLike["onclose"] = null;
  onerror: WsLike["onerror"] = null;
  constructor(readonly url: string, readonly headers: Record<string, string>) {}
  send(data: string) {
    this.sent.push(data);
  }
  close(code?: number, reason?: string) {
    this.closed = { code, reason };
    this.readyState = 3;
  }
  // test side
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code, reason: "" });
  }
  deliver(msg: unknown) {
    this.onmessage?.({ data: typeof msg === "string" ? msg : JSON.stringify(msg) });
  }
  get messages(): RunnerToWorker[] {
    return this.sent.filter((s) => s !== "ping").map((s) => RunnerToWorker.parse(JSON.parse(s)));
  }
}

interface Started { input: StartAgentRun; signal: AbortSignal; finish: () => void }

function setup(opts: { random?: () => number; startRun?: (input: StartAgentRun, signal: AbortSignal) => Promise<void> } = {}) {
  const timers = new FakeTimers();
  const sockets: FakeWs[] = [];
  const started: Started[] = [];
  const logs: string[] = [];
  const activeCounts: number[] = [];
  const client = new RunnerClient({
    hubBaseUrl: "https://hub.example.dev/",
    token: "tok_secret",
    version: "phonepilot-runner/9.9.9",
    host: "mac-mini",
    timers,
    now: () => timers.now,
    random: opts.random ?? (() => 1),
    log: (m) => logs.push(m),
    connect: (url, headers) => {
      const ws = new FakeWs(url, headers);
      sockets.push(ws);
      return ws;
    },
    onActiveChange: (n) => activeCounts.push(n),
    startRun: opts.startRun ?? ((input, signal) => new Promise<void>((resolve) => started.push({ input, signal, finish: resolve }))),
  });
  const ws = () => sockets.at(-1)!;
  return { client, timers, sockets, started, logs, activeCounts, ws };
}

const run = (over: Partial<StartAgentRun> = {}): StartAgentRun => ({ ...(startFixture as StartAgentRun), ...over });
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("RunnerClient", () => {
  it("connects to the ws form of HUB_BASE_URL with the Bearer token and says hello", () => {
    const { client, ws } = setup();
    client.start();
    expect(ws().url).toBe("wss://hub.example.dev/ws/runner");
    expect(ws().headers).toEqual({ Authorization: "Bearer tok_secret" });
    ws().open();
    expect(ws().messages).toEqual([{ t: "hello", protocol: 1, version: "phonepilot-runner/9.9.9", host: "mac-mini", activeRunIds: [] }]);
    expect(runnerSocketUrl("http://127.0.0.1:8787")).toBe("ws://127.0.0.1:8787/ws/runner");
  });

  it("sends a heartbeat and a ping every RUNNER_HEARTBEAT_MS while open", () => {
    const { client, ws, timers } = setup();
    client.start();
    ws().open();
    timers.advance(RUNNER_HEARTBEAT_MS - 1);
    expect(ws().sent).toHaveLength(1);
    timers.advance(1);
    expect(ws().messages.at(-1)).toEqual({ t: "heartbeat", activeRunIds: [] });
    expect(ws().sent.at(-1)).toBe("ping");
    ws().deliver("pong");
    timers.advance(RUNNER_HEARTBEAT_MS);
    expect(ws().messages.filter((m) => m.t === "heartbeat")).toHaveLength(2);
  });

  it("stops heartbeats when the socket closes", () => {
    const { client, ws, timers } = setup();
    client.start();
    ws().open();
    const first = ws();
    first.drop();
    timers.advance(RUNNER_HEARTBEAT_MS * 2 + 10);
    expect(first.messages.filter((m) => m.t === "heartbeat")).toHaveLength(0);
  });

  it("reconnects with capped exponential backoff and says hello again with the active runs", async () => {
    const { client, sockets, ws, timers, started } = setup({ random: () => 1 });
    client.start();
    ws().drop(); // connect failed
    expect(timers.pending).toEqual([{ in: 1000, every: undefined }]);
    timers.advance(1000);
    expect(sockets).toHaveLength(2);
    ws().drop();
    expect(timers.pending[0]!.in).toBe(2000);
    timers.advance(2000);
    for (const expected of [4000, 8000, 16000, 30000, 30000]) {
      ws().drop();
      expect(timers.pending[0]!.in).toBe(expected);
      timers.advance(expected);
    }
    ws().open();
    ws().deliver({ t: "start", run: run() });
    expect(started).toHaveLength(1);
    // A successful open resets the backoff.
    ws().drop();
    expect(timers.pending.find((t) => !t.every)!.in).toBe(1000);
    timers.advance(1000);
    ws().open();
    expect(ws().messages[0]).toMatchObject({ t: "hello", activeRunIds: [startFixture.runId] });
    await flush();
  });

  it("backoff jitter stays between half and all of the step", () => {
    expect(backoffDelay(0, 1000, 30_000, () => 0)).toBe(500);
    expect(backoffDelay(3, 1000, 30_000, () => 0.5)).toBe(6000);
    expect(backoffDelay(50, 1000, 30_000, () => 1)).toBe(30_000);
  });

  it("start → accepted at once, and the run gets the input", () => {
    const { client, ws, started, activeCounts } = setup();
    client.start();
    ws().open();
    ws().deliver({ t: "start", run: run() });
    expect(ws().messages.at(-1)).toEqual({ t: "accepted", runId: startFixture.runId });
    expect(started).toHaveLength(1);
    expect(started[0]!.input).toEqual(startFixture);
    expect(client.activeRunIds).toEqual([startFixture.runId]);
    expect(activeCounts).toEqual([1]);
  });

  it("a duplicate start for an active runId is accepted again without starting a second run", () => {
    const { client, ws, started } = setup();
    client.start();
    ws().open();
    ws().deliver({ t: "start", run: run() });
    ws().deliver({ t: "start", run: run() });
    expect(ws().messages.filter((m) => m.t === "accepted")).toHaveLength(2);
    expect(started).toHaveLength(1);
  });

  it("a start by phone is accepted and handed to the run with its phone and hub as sent", () => {
    const { client, ws, started, logs } = setup();
    client.start();
    ws().open();
    ws().deliver({ t: "start", run: byPhoneFixture });
    expect(ws().messages.at(-1)).toEqual({ t: "accepted", runId: "run_03" });
    expect(started[0]!.input).toEqual(byPhoneFixture);
    expect(logs).toContain('run run_03 started on "iQOO" (hub rig_01, agent)');
  });

  it("one run per phone: a second task on the same phone is rejected busy, naming the phone", () => {
    const { client, ws, started } = setup();
    client.start();
    ws().open();
    ws().deliver({ t: "start", run: run({ runId: "run_a", rigId: "rig_1", phoneId: "ph_1", phoneName: "iQOO" }) });
    ws().deliver({ t: "start", run: run({ runId: "run_b", rigId: "rig_1", phoneId: "ph_1", phoneName: "iQOO" }) });
    expect(ws().messages.at(-1)).toEqual({ t: "rejected", runId: "run_b", error: "busy", detail: 'run run_a is already working on "iQOO"' });
    expect(started.map((s) => s.input.runId)).toEqual(["run_a"]);
  });

  it("one run per hub: two phones sharing one Clicker can't run at once; phones on other Clickers can", () => {
    const { client, ws, started } = setup();
    client.start();
    ws().open();
    ws().deliver({ t: "start", run: run({ runId: "run_a", rigId: "rig_1", phoneId: "ph_1", phoneName: "iQOO" }) });
    ws().deliver({ t: "start", run: run({ runId: "run_b", rigId: "rig_1", phoneId: "ph_2", phoneName: "iPhone" }) });
    expect(ws().messages.at(-1)).toEqual({ t: "rejected", runId: "run_b", error: "busy",
      detail: 'run run_a is using the Phonepilot Keyboard on "iQOO"; a Keyboard works on one phone at a time' });
    ws().deliver({ t: "start", run: run({ runId: "run_c", rigId: "rig_2", phoneId: "ph_3", phoneName: "Pixel" }) });
    expect(ws().messages.at(-1)).toEqual({ t: "accepted", runId: "run_c" });
    expect(started.map((s) => s.input.runId)).toEqual(["run_a", "run_c"]);
  });

  it("the same phone is busy even when a start names another hub (its Clicker changed between runs)", () => {
    const { client, ws } = setup();
    client.start();
    ws().open();
    ws().deliver({ t: "start", run: run({ runId: "run_a", rigId: "rig_1", phoneId: "ph_1" }) });
    ws().deliver({ t: "start", run: run({ runId: "run_b", rigId: "rig_2", phoneId: "ph_1" }) });
    expect(ws().messages.at(-1)).toEqual({ t: "rejected", runId: "run_b", error: "busy", detail: "run run_a is already working on phone ph_1" });
  });

  it("a start from an older Worker (no phoneId) is keyed by its hub, and still clashes with a phone run on that hub", () => {
    const { client, ws, logs } = setup();
    client.start();
    ws().open();
    ws().deliver({ t: "start", run: run({ runId: "run_a", rigId: "rig_1" }) });
    expect(logs).toContain("run run_a started on the phone on hub rig_1 (agent)");
    ws().deliver({ t: "start", run: run({ runId: "run_b", rigId: "rig_1", phoneId: "ph_1", phoneName: "iQOO" }) });
    expect(ws().messages.at(-1)).toMatchObject({ t: "rejected", runId: "run_b", error: "busy" });
    expect(JSON.stringify(ws().messages.at(-1))).not.toMatch(/\brig\b|\bboard\b|Clicker/);
  });

  it("phoneKeyOf and phoneLabelOf fall back to the hub for an older Worker", () => {
    expect(phoneKeyOf({ rigId: "rig_1", phoneId: "ph_1" })).toBe("ph_1");
    expect(phoneKeyOf({ rigId: "rig_1" })).toBe("hub:rig_1");
    expect(phoneLabelOf({ rigId: "rig_1", phoneId: "ph_1", phoneName: " iQOO " })).toBe('"iQOO"');
    expect(phoneLabelOf({ rigId: "rig_1", phoneId: "ph_1", phoneName: "" })).toBe("phone ph_1");
    expect(phoneLabelOf({ rigId: "rig_1" })).toBe("the phone on hub rig_1");
  });

  it("a second legacy run on the same hub is rejected busy; another hub runs side by side", () => {
    const { client, ws, started } = setup();
    client.start();
    ws().open();
    ws().deliver({ t: "start", run: run({ runId: "run_a", rigId: "rig_1" }) });
    ws().deliver({ t: "start", run: run({ runId: "run_b", rigId: "rig_1" }) });
    expect(ws().messages.at(-1)).toMatchObject({ t: "rejected", runId: "run_b", error: "busy" });
    ws().deliver({ t: "start", run: run({ runId: "run_c", rigId: "rig_2" }) });
    expect(ws().messages.at(-1)).toEqual({ t: "accepted", runId: "run_c" });
    expect(started.map((s) => s.input.runId)).toEqual(["run_a", "run_c"]);
    expect(client.activeRunIds).toEqual(["run_a", "run_c"]);
  });

  it("the phone and its hub are free again once its run ends", async () => {
    const { client, ws, started, activeCounts } = setup();
    client.start();
    ws().open();
    ws().deliver({ t: "start", run: run({ runId: "run_a" }) });
    started[0]!.finish();
    await flush();
    expect(client.activeRunIds).toEqual([]);
    expect(activeCounts).toEqual([1, 0]);
    ws().deliver({ t: "start", run: run({ runId: "run_b" }) });
    expect(ws().messages.at(-1)).toEqual({ t: "accepted", runId: "run_b" });
  });

  it("a crashing run is logged and freed", async () => {
    const { client, ws, logs } = setup({ startRun: () => { throw new Error("boom"); } });
    client.start();
    ws().open();
    ws().deliver({ t: "start", run: run() });
    expect(ws().messages.at(-1)).toEqual({ t: "accepted", runId: startFixture.runId });
    await flush();
    expect(client.activeRunIds).toEqual([]);
    expect(logs.some((l) => l.includes("crashed") && l.includes("boom"))).toBe(true);
  });

  it("cancel aborts that run with a plain abort (a user cancel); unknown runIds are ignored", () => {
    const { client, ws, started } = setup();
    client.start();
    ws().open();
    ws().deliver({ t: "start", run: run({ runId: "run_a", rigId: "rig_1" }) });
    ws().deliver({ t: "start", run: run({ runId: "run_b", rigId: "rig_2" }) });
    ws().deliver({ t: "cancel", runId: "nope" });
    ws().deliver({ t: "cancel", runId: "run_a" });
    expect(started[0]!.signal.aborted).toBe(true);
    expect((started[0]!.signal.reason as Error).name).toBe("AbortError");
    expect(started[1]!.signal.aborted).toBe(false);
  });

  it("a disconnect does not abort active runs", () => {
    const { client, ws, started, timers } = setup();
    client.start();
    ws().open();
    ws().deliver({ t: "start", run: run() });
    ws().drop();
    timers.advance(60_000);
    expect(started[0]!.signal.aborted).toBe(false);
    expect(client.activeRunIds).toEqual([startFixture.runId]);
  });

  it("a silent socket (no frames, not even pong) is dropped and reconnected", () => {
    const { client, sockets, ws, timers } = setup();
    client.start();
    ws().open();
    const first = ws();
    timers.advance(RUNNER_HEARTBEAT_MS * 4 + 1000);
    expect(first.closed).toMatchObject({ code: 4000 });
    expect(sockets.length).toBeGreaterThan(1);
  });

  it("a socket that never opens is closed after 15 s and retried with the usual backoff", () => {
    const { client, sockets, ws, timers, logs } = setup({ random: () => 1 });
    client.start();
    const first = ws();
    timers.advance(HANDSHAKE_TIMEOUT_MS - 1);
    expect(first.closed).toBeNull();
    timers.advance(1);
    expect(first.closed).toMatchObject({ code: 4000 });
    expect(first.onclose).toBeNull();
    expect(logs.at(-2)).toContain("within 15 s");
    expect(timers.pending).toEqual([{ in: 1000, every: undefined }]);
    timers.advance(1000);
    expect(sockets).toHaveLength(2);
    // The next try still backs off further when it hangs too.
    timers.advance(HANDSHAKE_TIMEOUT_MS);
    expect(ws().closed).toMatchObject({ code: 4000 });
    expect(timers.pending).toEqual([{ in: 2000, every: undefined }]);
  });

  it("the handshake timer is cleared once the socket opens, closes or the client stops", () => {
    const opened = setup();
    opened.client.start();
    opened.ws().open();
    expect(opened.timers.pending).toEqual([{ in: RUNNER_HEARTBEAT_MS, every: RUNNER_HEARTBEAT_MS }]);
    opened.timers.advance(HANDSHAKE_TIMEOUT_MS * 2);
    expect(opened.ws().closed).toBeNull();
    expect(opened.sockets).toHaveLength(1);

    const failed = setup();
    failed.client.start();
    failed.ws().drop();
    expect(failed.timers.pending).toEqual([{ in: 1000, every: undefined }]);

    const stopped = setup();
    stopped.client.start();
    stopped.client.stop();
    expect(stopped.timers.pending).toEqual([]);
  });

  it("invalid frames are ignored; an unreadable start that names a runId is rejected bad_request", () => {
    const { client, ws, started } = setup();
    client.start();
    ws().open();
    ws().deliver("{not json");
    ws().deliver({ t: "nope" });
    ws().deliver({ t: "start", run: { runId: "run_x", rigId: "rig_1" } });
    expect(ws().messages.at(-1)).toMatchObject({ t: "rejected", runId: "run_x", error: "bad_request" });
    expect(started).toHaveLength(0);
  });

  it("stopAll aborts every run with the reason and waits for them", async () => {
    const { client, ws, started } = setup();
    client.start();
    ws().open();
    ws().deliver({ t: "start", run: run({ runId: "run_a", rigId: "rig_1" }) });
    ws().deliver({ t: "start", run: run({ runId: "run_b", rigId: "rig_2" }) });
    for (const s of started) s.signal.addEventListener("abort", () => s.finish());
    const reason = new Error("shutdown");
    await client.stopAll(reason, 1000);
    expect(started.map((s) => s.signal.reason)).toEqual([reason, reason]);
    expect(client.activeRunIds).toEqual([]);
  });

  it("stop closes the socket and never reconnects", () => {
    const { client, sockets, ws, timers } = setup();
    client.start();
    ws().open();
    client.stop();
    expect(ws().closed).toMatchObject({ code: 1000 });
    timers.advance(120_000);
    expect(sockets).toHaveLength(1);
  });

  it("never logs the token", () => {
    const { client, ws, logs, timers } = setup();
    client.start();
    ws().drop();
    timers.advance(1000);
    ws().open();
    expect(logs.join("\n")).not.toContain("tok_secret");
  });
});
