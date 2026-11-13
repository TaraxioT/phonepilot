// Lane A. Starts an agent or repair run in the rig's AgentContainer. Cancel lives in routes/cancel.ts (lane C).
import { HubError, type StartAgentRun } from "@esp-auto/contracts";
import type { Env } from "../env.js";

/** Resolves once the container accepted the run (202). The run then reports through /internal/runs/:runId/events. */
export async function startAgentRun(env: Env, input: StartAgentRun): Promise<void> {
  const stub = env.AGENT.getByName(input.rigId);
  const res = await stub.fetch(new Request("http://agent/runs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  }));
  if (res.status === 202) {
    await res.body?.cancel();
    // The DO watches the run from here on, so a dead container can't leave it "running" forever.
    // The run is already going; failing to arm the watchdog must not report a failed start.
    await stub.trackRun({ runId: input.runId, rigId: input.rigId })
      .catch((e: unknown) => console.error("agent watchdog not armed for", input.runId, e instanceof Error ? e.message : e));
    return;
  }
  const detail = `agent container ${res.status}: ${(await res.text()).slice(0, 300)}`;
  throw new HubError(res.status === 409 ? "busy" : "internal", detail);
}
