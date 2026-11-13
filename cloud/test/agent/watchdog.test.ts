import { env } from "cloudflare:workers";
import { RUNNER_STALE_MS, type Run } from "@esp-auto/contracts";
import { describe, expect, it } from "vitest";
import { STALL_MS, APPROVAL_STALL_MS, failAgentRun, lastEventAt, runVerdict } from "../../src/agent/watchdog.js";
import { getRun, insertRun, newRunId } from "../../src/db.js";
import { hubFor } from "../../src/hub/client.js";
import { createRig } from "../routes/helpers.js";

const now = 1_800_000_000_000;
const run = (over: Partial<Run> = {}): Run => ({ id: "run_1", rigId: "rig_1", kind: "agent", status: "running", prompt: "p", recipeId: null,
  recipeVersion: null, summary: null, startedAt: now - 60_000, endedAt: null, ...over });
const alive = { lastSeenAt: now - 5_000, runIds: ["run_1"] };

describe("runVerdict", () => {
  it("stops watching a run that ended or is gone", () => {
    expect(runVerdict(null, alive, null, now)).toEqual({ kind: "done" });
    for (const status of ["succeeded", "failed", "cancelled"] as const) expect(runVerdict(run({ status }), alive, null, now).kind).toBe("done");
  });

  it("a healthy run with recent events is ok", () => {
    expect(runVerdict(run(), alive, now - 5_000, now)).toEqual({ kind: "ok" });
    expect(runVerdict(run(), { lastSeenAt: now - 5_000, runIds: null }, now - 5_000, now)).toEqual({ kind: "ok" }); // never reported: rely on stall
  });

  it("a runner that is reconnecting (silent, but less than RUNNER_STALE_MS) does not fail the run", () => {
    expect(runVerdict(run(), { lastSeenAt: now - RUNNER_STALE_MS + 1_000, runIds: ["run_1"] }, now - 5_000, now)).toEqual({ kind: "ok" });
  });

  it("fails the run when the runner has been offline longer than RUNNER_STALE_MS", () => {
    const v = runVerdict(run(), { lastSeenAt: now - RUNNER_STALE_MS - 1, runIds: ["run_1"] }, now - 5_000, now);
    expect(v).toMatchObject({ kind: "fail" });
    expect(v.kind === "fail" && v.summary).toContain("local agent runner went offline");
    expect(runVerdict(run(), { lastSeenAt: null, runIds: null }, now - 5_000, now)).toMatchObject({ kind: "fail" });
    expect(runVerdict(run(), { lastSeenAt: now - 200, runIds: ["run_1"] }, now - 5_000, now, 100)).toMatchObject({ kind: "fail" });
  });

  it("fails the run when the runner no longer has it", () => {
    const v = runVerdict(run(), { lastSeenAt: now - 5_000, runIds: [] }, now - 5_000, now);
    expect(v.kind === "fail" && v.summary).toContain("local runner restarted and no longer has this run");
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

    expect(await failAgentRun(env, rig.rigId, runId, "The local agent runner went offline")).toBe(true);
    expect(await getRun(env.DB, runId)).toMatchObject({ status: "failed", summary: "The local agent runner went offline" });
    expect(await lastEventAt(env.DB, runId)).not.toBeNull();
    expect((await hub.status()).activeRunId).toBeNull();
    expect(await hub.claimRun(newRunId())).toBe(true); // the rig takes new runs again

    // A run that already ended is left as it was.
    expect(await failAgentRun(env, rig.rigId, runId, "again")).toBe(false);
    expect((await getRun(env.DB, runId))!.summary).toBe("The local agent runner went offline");
  });
});
