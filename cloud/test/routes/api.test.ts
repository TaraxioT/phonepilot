import { env } from "cloudflare:workers";
import { ApiError, CmdEnvelope, DeviceAck, RigListResponse, RigStatus, RUNNER_DO_NAME, RunDetail, SnapshotResponse, StartRunResponse } from "@phonepilot/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { insertRun, newRunId } from "../../src/db.js";
import { hubFor } from "../../src/hub/client.js";
import { encodeBase64 } from "../../src/hub/frames.js";
import { runDeps } from "../../src/routes/api.js";
import { cancelRunExecution as realCancel } from "../../src/routes/cancel.js";
import { autoAck, openBridge, openPhone, sleep } from "../hub/sockets.js";
import { api, createRig, internal } from "./helpers.js";

const startAgentRun = vi.fn<typeof runDeps.startAgentRun>();
const cancelRunExecution = vi.fn<typeof runDeps.cancelRunExecution>();
runDeps.startAgentRun = startAgentRun;
runDeps.cancelRunExecution = cancelRunExecution;

const post = (path: string, data?: unknown) => api(path, { method: "POST", body: data === undefined ? undefined : JSON.stringify(data) });
const JPEG = new Uint8Array([0xff, 0xd8, 9, 8, 7, 0xff, 0xd9]);

beforeEach(() => {
  startAgentRun.mockReset().mockResolvedValue(undefined);
  cancelRunExecution.mockReset().mockResolvedValue(undefined);
});

async function startRun(rigId: string, prompt = "Text Mom hello") {
  const res = await post("/api/runs", { rigId, prompt });
  return res;
}

describe("public API: runs", () => {
  it("POST /api/runs creates a queued run, sets activeRunId and calls startAgentRun with kind 'agent' and the rig platform", async () => {
    const rig = await createRig("android");
    const res = await startRun(rig.rigId);
    expect(res.status).toBe(201);
    const { runId } = StartRunResponse.parse(await res.json());
    expect(startAgentRun).toHaveBeenCalledOnce();
    expect(startAgentRun.mock.calls[0]![1]).toEqual({ runId, rigId: rig.rigId, phoneId: `ph_${rig.rigId}`, phoneName: "test rig", kind: "agent",
      prompt: "Text Mom hello", platform: "android" });
    expect((await hubFor(env, rig.rigId).status()).activeRunId).toBe(runId);
    const detail = RunDetail.parse(await (await api(`/api/runs/${runId}`)).json());
    expect(detail.run).toMatchObject({ id: runId, rigId: rig.rigId, kind: "agent", status: "queued", prompt: "Text Mom hello", endedAt: null });
  });

  it("POST /api/runs while another run is active → 409", async () => {
    const rig = await createRig();
    expect((await startRun(rig.rigId)).status).toBe(201);
    const second = await startRun(rig.rigId);
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ error: "conflict" });
    expect(startAgentRun).toHaveBeenCalledOnce();
  });

  it("POST /api/runs: startAgentRun failing marks the run failed and frees the rig", async () => {
    const rig = await createRig();
    startAgentRun.mockRejectedValueOnce(new Error("runner exploded"));
    const res = await startRun(rig.rigId);
    expect(res.status).toBe(500);
    expect((await hubFor(env, rig.rigId).status()).activeRunId).toBeNull();
    const { runs } = await (await api(`/api/runs?rigId=${rig.rigId}`)).json<{ runs: { status: string; summary: string }[] }>();
    expect(runs[0]).toMatchObject({ status: "failed" });
    expect(runs[0]!.summary).toContain("runner exploded");
  });

  it("POST /api/runs with no local runner → 503 runner_offline, run failed with the reason, rig freed", async () => {
    const rig = await createRig();
    // What arrives over RPC from AgentRunner.startRun: only the message, "<code>: <detail>".
    startAgentRun.mockRejectedValueOnce(new Error("runner_offline: no local agent runner is connected; start it on your Mac"));
    const res = await startRun(rig.rigId);
    expect(res.status).toBe(503);
    const err = ApiError.parse(await res.json());
    expect(err.error).toBe("runner_offline");
    expect(err.detail).toContain("start it on your Mac");
    expect((await hubFor(env, rig.rigId).status()).activeRunId).toBeNull();
    const { runs } = await (await api(`/api/runs?rigId=${rig.rigId}`)).json<{ runs: { status: string; summary: string }[] }>();
    expect(runs[0]).toMatchObject({ status: "failed" });
    expect(runs[0]!.summary).toContain("no local agent runner is connected");
  });

  it("POST /api/runs: unknown rig → 404, bad body → 400", async () => {
    expect((await startRun("no-such-rig")).status).toBe(404);
    expect((await post("/api/runs", { rigId: "x", prompt: "" })).status).toBe(400);
  });

  it("GET /api/runs/:id returns events in seq order", async () => {
    const rig = await createRig();
    const { runId } = StartRunResponse.parse(await (await startRun(rig.rigId)).json());
    for (const text of ["a", "b", "c"]) {
      await internal(`/internal/runs/${runId}/events`, { method: "POST", body: JSON.stringify({ type: "agent_text", text }) });
    }
    const detail = RunDetail.parse(await (await api(`/api/runs/${runId}`)).json());
    expect(detail.events.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(detail.events.map((e) => e.event.type)).toEqual(["status", "agent_text", "agent_text", "agent_text"]);
    expect((await api("/api/runs/nope")).status).toBe(404);
  });

  it("GET /api/runs?rigId= lists that rig's runs, newest first", async () => {
    const rig = await createRig();
    const other = await createRig();
    for (const [i, r] of [rig, rig, other].entries()) {
      await insertRun(env.DB, { id: newRunId(), rigId: r.rigId, kind: "recipe", status: "succeeded", prompt: null, recipeId: "rc", recipeVersion: 1,
        summary: null, startedAt: 1000 + i, endedAt: 2000 });
    }
    const { runs } = await (await api(`/api/runs?rigId=${rig.rigId}`)).json<{ runs: { rigId: string; startedAt: number }[] }>();
    expect(runs.map((r) => r.startedAt)).toEqual([1001, 1000]);
    expect(runs.every((r) => r.rigId === rig.rigId)).toBe(true);
  });
});

describe("public API: rig control", () => {
  it("POST /api/rigs/:id/stop cancels the active run (status cancelled) and pauses", async () => {
    const rig = await createRig();
    const bridge = await openBridge(rig.rigId, rig.bridgeToken);
    const { runId } = StartRunResponse.parse(await (await startRun(rig.rigId)).json());
    const res = await post(`/api/rigs/${rig.rigId}/stop`);
    expect(res.status).toBe(200);
    expect(RigStatus.parse(await res.json())).toMatchObject({ paused: true, activeRunId: null });
    expect(CmdEnvelope.parse(await bridge.next((m) => m.t === "cmd")).cmd.op).toBe("release_all");
    const detail = RunDetail.parse(await (await api(`/api/runs/${runId}`)).json());
    expect(detail.run).toMatchObject({ status: "cancelled" });
    expect(detail.run.endedAt).toBeTypeOf("number");
    expect(detail.events.at(-1)!.event).toEqual({ type: "done", outcome: "cancelled", summary: "Stopped by user" });
    expect(cancelRunExecution).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: runId, kind: "agent" }));
    expect((await startRun(rig.rigId)).status).toBe(201); // rig is free again
  });

  it("POST /api/rigs/:id/stop frees the rig even when cancelling the execution fails", async () => {
    const rig = await createRig();
    const { runId } = StartRunResponse.parse(await (await startRun(rig.rigId)).json());
    cancelRunExecution.mockRejectedValueOnce(new Error("runner unreachable"));
    const res = await post(`/api/rigs/${rig.rigId}/stop`);
    expect(res.status).toBe(200);
    expect(RigStatus.parse(await res.json()).activeRunId).toBeNull();
    expect(RunDetail.parse(await (await api(`/api/runs/${runId}`)).json()).run.status).toBe("cancelled");
    await post(`/api/rigs/${rig.rigId}/resume`);
    expect((await startRun(rig.rigId)).status).toBe(201);
  });

  it("POST /api/rigs/:id/stop with no active run just pauses; resume unpauses", async () => {
    const rig = await createRig();
    expect(RigStatus.parse(await (await post(`/api/rigs/${rig.rigId}/stop`)).json()).paused).toBe(true);
    expect(cancelRunExecution).not.toHaveBeenCalled();
    expect(RigStatus.parse(await (await post(`/api/rigs/${rig.rigId}/resume`)).json()).paused).toBe(false);
  });

  it("POST /api/rigs/:id/command sends a CommandInput and returns the DeviceAck", async () => {
    const rig = await createRig();
    autoAck(await openBridge(rig.rigId, rig.bridgeToken));
    const res = await post(`/api/rigs/${rig.rigId}/command`, { cmd: { op: "consumer", usage: "HOME" } });
    expect(DeviceAck.parse(await res.json()).ok).toBe(true);
    expect((await post(`/api/rigs/${rig.rigId}/command`, { cmd: { op: "nope" } })).status).toBe(400);
  });

  it("POST /api/rigs/:id/snapshot returns FrameMeta; GET /api/frames/:key streams it", async () => {
    const rig = await createRig();
    const phone = await openPhone(rig.rigId, rig.phoneToken);
    phone.ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data)) as { t: string; id: string };
      if (m.t === "frame_req") phone.send({ t: "frame", id: m.id, ts: 1, w: 600, h: 1300, jpegB64: encodeBase64(JPEG), ocr: [] });
    });
    const res = await post(`/api/rigs/${rig.rigId}/snapshot`);
    expect(res.status).toBe(200);
    const { frame } = SnapshotResponse.parse(await res.json());
    expect(frame).toMatchObject({ w: 600, h: 1300 });
    const img = await api(`/api/frames/${encodeURIComponent(frame.frameKey)}`);
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/jpeg");
    expect(new Uint8Array(await img.arrayBuffer())).toEqual(JPEG);
  });

  it("GET /api/frames/:key (frameKey URL-encoded); unknown key → 404", async () => {
    expect((await api(`/api/frames/${encodeURIComponent("frames/x/20261112/nope.jpg")}`)).status).toBe(404);
    expect((await api(`/api/frames/${encodeURIComponent("secrets/x")}`)).status).toBe(404);
  });

  it("snapshot with no phone → 503 phone_offline; unknown rig → 404", async () => {
    const rig = await createRig();
    const res = await post(`/api/rigs/${rig.rigId}/snapshot`);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "phone_offline" });
    expect((await post("/api/rigs/nope/stop")).status).toBe(404);
  });

  it("GET /api/rigs reports each rig's live status", async () => {
    const rig = await createRig();
    await openBridge(rig.rigId, rig.bridgeToken);
    await sleep(50);
    const list = RigListResponse.parse(await (await api("/api/rigs")).json());
    expect(list.rigs.find((r) => r.id === rig.rigId)!.status.bridge).toMatchObject({ online: true, fw: "0.2.0" });
  });
});

describe("cancelRunExecution", () => {
  it("swallows failures from the runner or workflow", async () => {
    const real = realCancel;
    const fakeEnv = {
      AGENT_RUNNER: { getByName: () => ({ cancelRun: async () => { throw new Error("runner_offline: no runner"); } }) },
      RECIPE_RUN: { get: async () => { throw new Error("instance.not_found"); } },
    } as unknown as typeof env;
    const run = { id: "r", rigId: "g", kind: "agent", status: "running", prompt: null, recipeId: null, recipeVersion: null, summary: null,
      startedAt: 0, endedAt: null } as const;
    await expect(real(fakeEnv, run)).resolves.toBeUndefined();
    await expect(real(fakeEnv, { ...run, kind: "recipe" })).resolves.toBeUndefined();
  });

  it("cancels agent runs on the local runner and recipe runs in the workflow", async () => {
    const real = realCancel;
    const calls: string[] = [];
    const fakeEnv = {
      AGENT_RUNNER: { getByName: (n: string) => ({ cancelRun: async (runId: string) => { calls.push(`${n} cancelRun ${runId}`); } }) },
      RECIPE_RUN: { get: async (id: string) => ({ terminate: async () => { calls.push(`terminate ${id}`); } }) },
    } as unknown as typeof env;
    const run = { id: "run1", rigId: "rig1", kind: "agent", status: "running", prompt: null, recipeId: null, recipeVersion: null, summary: null,
      startedAt: 0, endedAt: null } as const;
    await real(fakeEnv, run);
    await real(fakeEnv, { ...run, id: "run2", kind: "recipe" });
    expect(calls).toEqual([`${RUNNER_DO_NAME} cancelRun run1`, "terminate run2"]);
  });
});
