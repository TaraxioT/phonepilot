// Lane A: the AgentRunner DO (the local agent runner's WebSocket end) and its watchdog.
import { env, exports } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { hubErrorCode, RUNNER_DO_NAME, RunnerStatus, type StartAgentRun } from "@esp-auto/contracts";
import { describe, expect, it } from "vitest";
import type { AgentRunner } from "../../src/agent/AgentRunner.js";
import { getRun, insertRun, newRunId } from "../../src/db.js";
import { hubFor } from "../../src/hub/client.js";
import { sleep, socketFrom, type TestSocket } from "../hub/sockets.js";
import { api, BASE, createRig } from "../routes/helpers.js";

type Stub = DurableObjectStub<AgentRunner>;

/** A fresh AgentRunner per test (the production one is the singleton RUNNER_DO_NAME). */
const freshRunner = (): Stub => env.AGENT_RUNNER.getByName(`test-${crypto.randomUUID()}`);

const hello = (activeRunIds: string[] = []) => ({ t: "hello", protocol: 1, version: "esp-auto-runner/0.2.0", host: "georges-mac", activeRunIds });

async function connect(stub: Stub, activeRunIds?: string[]): Promise<TestSocket> {
  const s = await socketFrom(await stub.fetch(`${BASE}/ws/runner`, { headers: { Upgrade: "websocket" } }), "runner");
  if (activeRunIds) {
    s.send(hello(activeRunIds));
    for (let i = 0; i < 100 && !(await stub.status()).host; i++) await sleep(10);
  }
  return s;
}

/** Answers every `start` with `reply(run)` (default: accepted). */
function answer(s: TestSocket, reply: (run: StartAgentRun) => unknown = (run) => ({ t: "accepted", runId: run.runId })): void {
  s.ws.addEventListener("message", (e) => {
    const m = JSON.parse(String(e.data)) as { t: string; run: StartAgentRun };
    if (m.t === "start") s.send(reply(m.run));
  });
}

const input = (runId: string, rigId = "rig_1"): StartAgentRun => ({ runId, rigId, kind: "agent", prompt: "Open Settings", platform: "ios" });

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try { await p; } catch (e) { return e; }
  throw new Error("expected a rejection");
}

const tracked = (stub: Stub) => runInDurableObject(stub, async (_r: AgentRunner, state) => [...(await state.storage.list({ prefix: "run:" })).keys()]);

/** A real rig with a claimed, running agent run in D1, started on `stub` by a runner that accepts it. */
async function runningRun(stub: Stub, runner: TestSocket) {
  const rig = await createRig("ios");
  const runId = newRunId();
  const hub = hubFor(env, rig.rigId);
  expect(await hub.claimRun(runId)).toBe(true);
  await insertRun(env.DB, { id: runId, rigId: rig.rigId, kind: "agent", status: "running", prompt: "p", recipeId: null, recipeVersion: null,
    summary: null, startedAt: Date.now(), endedAt: null });
  answer(runner);
  await stub.startRun(input(runId, rig.rigId));
  return { rig, runId, hub };
}

describe("/ws/runner", () => {
  const upgrade = (headers: Record<string, string> = {}) =>
    exports.default.fetch(`${BASE}/ws/runner`, { headers: { Upgrade: "websocket", ...headers } });

  it("rejects a missing or wrong INTERNAL_TOKEN with 401", async () => {
    expect((await upgrade()).status).toBe(401);
    expect((await upgrade({ Authorization: "Bearer nope" })).status).toBe(401);
  });

  it("connects with INTERNAL_TOKEN; GET /api/runner reflects hello and heartbeat", async () => {
    const s = await socketFrom(await upgrade({ Authorization: `Bearer ${env.INTERNAL_TOKEN}` }), "/ws/runner");
    const stub = env.AGENT_RUNNER.getByName(RUNNER_DO_NAME);
    s.send(hello(["run_a"]));
    for (let i = 0; i < 100 && !(await stub.status()).host; i++) await sleep(10);
    const status = RunnerStatus.parse(await (await api("/api/runner")).json());
    expect(status).toMatchObject({ online: true, host: "georges-mac", version: "esp-auto-runner/0.2.0", activeRunIds: ["run_a"] });
    expect(status.connectedAt).toBeTypeOf("number");
    expect(status.lastSeenAt).toBeTypeOf("number");

    s.send({ t: "heartbeat", activeRunIds: [] });
    for (let i = 0; i < 100 && (await stub.status()).activeRunIds.length; i++) await sleep(10);
    expect((await stub.status()).activeRunIds).toEqual([]);
    s.ws.close(1000, "done");
  });

  it("GET /api/runner needs Access", async () => {
    expect((await exports.default.fetch(`${BASE}/api/runner`)).status).toBe(401);
  });
});

describe("AgentRunner", () => {
  it("is offline with no runner connected, and startRun says runner_offline", async () => {
    const stub = freshRunner();
    expect(await stub.status()).toEqual({ online: false, activeRunIds: [] });
    const err = await rejection(stub.startRun(input("run_x")));
    expect(hubErrorCode(err)).toBe("runner_offline");
    expect(String((err as Error).message)).toContain("start it on your Mac");
  });

  it("start → accepted: sends the run, tracks it and arms the watchdog", async () => {
    const stub = freshRunner();
    const runner = await connect(stub, []);
    answer(runner);
    await stub.startRun(input("run_ok"));
    expect(await runner.next((m) => m.t === "start")).toEqual({ t: "start", run: input("run_ok") });
    expect(await tracked(stub)).toEqual(["run:run_ok"]);
    expect(await runInDurableObject(stub, (_r: AgentRunner, state) => state.storage.getAlarm())).not.toBeNull();
    expect((await stub.status()).activeRunIds).toEqual(["run_ok"]);
  });

  it("start → rejected busy throws busy with the runner's detail and tracks nothing", async () => {
    const stub = freshRunner();
    const runner = await connect(stub, []);
    answer(runner, (run) => ({ t: "rejected", runId: run.runId, error: "busy", detail: "rig_1 already has a run here" }));
    const err = await rejection(stub.startRun(input("run_busy")));
    expect(hubErrorCode(err)).toBe("busy");
    expect(String((err as Error).message)).toContain("already has a run here");
    expect(await tracked(stub)).toEqual([]);
  });

  it("no answer in time → timeout, and the runner is told to drop the run", async () => {
    const stub = freshRunner();
    const runner = await connect(stub, []);
    await runInDurableObject(stub, (r: AgentRunner) => { r.startTimeoutMs = 100; });
    expect(hubErrorCode(await rejection(stub.startRun(input("run_slow"))))).toBe("timeout");
    expect(await runner.next((m) => m.t === "cancel")).toEqual({ t: "cancel", runId: "run_slow" });
    expect(await tracked(stub)).toEqual([]);
  });

  it("a runner that is connected but silent past RUNNER_STALE_MS is offline", async () => {
    const stub = freshRunner();
    await connect(stub, []);
    await runInDurableObject(stub, (r: AgentRunner) => { r.staleMs = 50; });
    await sleep(100);
    expect((await stub.status()).online).toBe(false);
    expect(hubErrorCode(await rejection(stub.startRun(input("run_stale"))))).toBe("runner_offline");
  });

  it("a newer runner socket replaces the older one", async () => {
    const stub = freshRunner();
    const old = await connect(stub, []);
    await connect(stub, []);
    expect(await old.closed).toMatchObject({ code: 4000 });
    expect((await stub.status()).online).toBe(true);
  });

  it("cancelRun sends cancel and stops tracking the run", async () => {
    const stub = freshRunner();
    const runner = await connect(stub, []);
    answer(runner);
    await stub.startRun(input("run_c"));
    await stub.cancelRun("run_c");
    expect(await runner.next((m) => m.t === "cancel")).toEqual({ t: "cancel", runId: "run_c" });
    expect(await tracked(stub)).toEqual([]);
  });

  it("ignores invalid messages", async () => {
    const stub = freshRunner();
    const runner = await connect(stub, ["r1"]);
    runner.send("not json");
    runner.send({ t: "hello", protocol: 99 });
    runner.send({ t: "heartbeat", activeRunIds: ["r2"] });
    for (let i = 0; i < 100 && !(await stub.status()).activeRunIds.includes("r2"); i++) await sleep(10);
    expect(await stub.status()).toMatchObject({ online: true, host: "georges-mac", activeRunIds: ["r2"] });
  });
});

describe("AgentRunner watchdog", () => {
  it("fails a tracked run the runner no longer has (it restarted), frees the rig and cancels it on the runner", async () => {
    const stub = freshRunner();
    const runner = await connect(stub, []);
    const { runId, hub } = await runningRun(stub, runner);
    runner.send({ t: "heartbeat", activeRunIds: [] });
    for (let i = 0; i < 100 && (await stub.status()).activeRunIds.length; i++) await sleep(10);

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const run = await getRun(env.DB, runId);
    expect(run).toMatchObject({ status: "failed" });
    expect(run!.summary).toContain("local runner restarted and no longer has this run");
    expect((await hub.status()).activeRunId).toBeNull();
    expect(await runner.next((m) => m.t === "cancel")).toEqual({ t: "cancel", runId });
    expect(await tracked(stub)).toEqual([]);
  });

  it("fails a tracked run when the runner has been gone longer than RUNNER_STALE_MS", async () => {
    const stub = freshRunner();
    const runner = await connect(stub, []);
    const { runId, hub } = await runningRun(stub, runner);
    runner.ws.close(1001, "wifi gone");
    await runInDurableObject(stub, (r: AgentRunner) => { r.staleMs = 50; });
    await sleep(100);

    await runDurableObjectAlarm(stub);
    const run = await getRun(env.DB, runId);
    expect(run).toMatchObject({ status: "failed" });
    expect(run!.summary).toContain("local agent runner went offline");
    expect((await hub.status()).activeRunId).toBeNull();
  });

  it("does not fail a run while the runner is merely reconnecting within RUNNER_STALE_MS", async () => {
    const stub = freshRunner();
    const runner = await connect(stub, []);
    const { runId } = await runningRun(stub, runner);
    runner.ws.close(1001, "wifi blip");
    await sleep(20);

    // Socket gone, but heard from recently: keep going.
    await runDurableObjectAlarm(stub);
    expect(await getRun(env.DB, runId)).toMatchObject({ status: "running" });
    expect(await tracked(stub)).toEqual([`run:${runId}`]);

    // The runner is back and still has the run.
    await connect(stub, [runId]);
    await runDurableObjectAlarm(stub);
    expect(await getRun(env.DB, runId)).toMatchObject({ status: "running" });
    expect(await tracked(stub)).toEqual([`run:${runId}`]);
    // Still watching: the alarm re-armed itself.
    expect(await runInDurableObject(stub, (_r: AgentRunner, state) => state.storage.getAlarm())).not.toBeNull();
  });

  it("stops watching a run that ended", async () => {
    const stub = freshRunner();
    const runner = await connect(stub, []);
    const { runId } = await runningRun(stub, runner);
    await env.DB.prepare("UPDATE runs SET status = 'succeeded', ended_at = ? WHERE id = ?").bind(Date.now(), runId).run();
    await runDurableObjectAlarm(stub);
    expect(await tracked(stub)).toEqual([]);
    expect(await getRun(env.DB, runId)).toMatchObject({ status: "succeeded" });
  });
});
