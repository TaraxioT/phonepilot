import { HubError, RUNNER_DO_NAME, type StartAgentRun, hubErrorCode } from "@phonepilot/contracts";
import { describe, expect, it, vi } from "vitest";
import { startAgentRun } from "../../src/agent/startRun.js";
import type { Env } from "../../src/env.js";

const input: StartAgentRun = { runId: "run_01", rigId: "rig_42", kind: "agent", prompt: "Open Settings", platform: "ios" };

function fakeEnv(startRun: (run: StartAgentRun) => Promise<void>) {
  const getByName = vi.fn((_name: string) => ({ startRun }));
  return { env: { AGENT_RUNNER: { getByName } } as unknown as Env, getByName };
}

describe("startAgentRun", () => {
  it("hands the run to the single AgentRunner DO", async () => {
    const startRun = vi.fn(async (_run: StartAgentRun) => {});
    const { env, getByName } = fakeEnv(startRun);
    await startAgentRun(env, input);
    expect(getByName).toHaveBeenCalledWith(RUNNER_DO_NAME);
    expect(startRun).toHaveBeenCalledWith(input);
  });

  it("an RPC-flattened runner_offline keeps its code", async () => {
    // Over RPC only the message survives: "<code>: <detail>".
    const { env } = fakeEnv(async () => { throw new Error(new HubError("runner_offline", "no local agent runner is connected").message); });
    const err = await startAgentRun(env, input).catch((e: unknown) => e);
    expect(hubErrorCode(err)).toBe("runner_offline");
  });
});
