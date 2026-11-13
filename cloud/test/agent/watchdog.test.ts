import { env } from "cloudflare:workers";
import type { Run } from "@esp-auto/contracts";
import { describe, expect, it } from "vitest";
import { STALL_MS, APPROVAL_STALL_MS, failAgentRun, lastEventAt, runVerdict } from "../../src/agent/watchdog.js";
import { getRun, insertRun, newRunId } from "../../src/db.js";
import { hubFor } from "../../src/hub/client.js";
import { createRig } from "../routes/helpers.js";

const now = 1_800_000_000_000;
const run = (over: Partial<Run> = {}): Run => ({ id: "run_1", rigId: "rig_1", kind: "agent", status: "running", prompt: "p", recipeId: null,
  recipeVersion: null, summary: null, startedAt: now - 60_000, endedAt: null, ...over });
const alive = { running: true, runIds: ["run_1"] };

describe("runVerdict", () => {
  it("stops watching a run that ended or is gone", () => {
    expect(runVerdict(null, alive, null, now)).toEqual({ kind: "done" });
    for (const status of ["succeeded", "failed", "cancelled"] as const) expect(runVerdict(run({ status }), alive, null, now).kind).toBe("done");
  });

  it("a healthy run with recent events is ok", () => {
    expect(runVerdict(run(), alive, now - 5_000, now)).toEqual({ kind: "ok" });
    expect(runVerdict(run(), { running: true, runIds: null }, now - 5_000, now)).toEqual({ kind: "ok" }); // healthz unreadable: rely on stall
  });

  it("fails the run when the container stopped (the redeploy case)", () => {
    const v = runVerdict(run(), { running: false, runIds: null }, now - 5_000, now);
    expect(v).toMatchObject({ kind: "fail" });
    expect(v.kind === "fail" && v.summary).toContain("container stopped");
  });

  it("fails the run when the container no longer has it", () => {
    const v = runVerdict(run(), { running: true, runIds: [] }, now - 5_000, now);
    expect(v.kind === "fail" && v.summary).toContain("no longer has this run");
  });

  it("fails a run without events for too long, allowing longer while waiting for an approval", () => {
    expect(runVerdict(run(), alive, now - STALL_MS - 1, now)).toMatchObject({ kind: "fail" });
    expect(runVerdict(run({ status: "waiting_approval" }), alive, now - STALL_MS - 1, now)).toEqual({ kind: "ok" });
    expect(runVerdict(run({ status: "waiting_approval" }), alive, now - APPROVAL_STALL_MS - 1, now)).toMatchObject({ kind: "fail" });
  });
});

describe("failAgentRun", () => {
  it("marks the run failed, stores a done event and frees the rig", async () => {
    const rig = await createRig("ios");
    const runId = newRunId();
    const hub = hubFor(env, rig.rigId);
    expect(await hub.claimRun(runId)).toBe(true);
    await insertRun(env.DB, { id: runId, rigId: rig.rigId, kind: "agent", status: "running", prompt: "p", recipeId: null, recipeVersion: null,
      summary: null, startedAt: Date.now(), endedAt: null });

    expect(await failAgentRun(env, rig.rigId, runId, "The agent container stopped")).toBe(true);
    expect(await getRun(env.DB, runId)).toMatchObject({ status: "failed", summary: "The agent container stopped" });
    expect(await lastEventAt(env.DB, runId)).not.toBeNull();
    expect((await hub.status()).activeRunId).toBeNull();
    expect(await hub.claimRun(newRunId())).toBe(true); // the rig takes new runs again

    // A run that already ended is left as it was.
    expect(await failAgentRun(env, rig.rigId, runId, "again")).toBe(false);
    expect((await getRun(env.DB, runId))!.summary).toBe("The agent container stopped");
  });
});
