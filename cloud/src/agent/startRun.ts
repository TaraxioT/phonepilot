// Lane A. Starts an agent or repair run in the rig's AgentContainer. Cancel lives in routes/cancel.ts (lane C).
import { HubError, type StartAgentRun } from "@esp-auto/contracts";
import type { Env } from "../env.js";

/** Resolves once the container accepted the run (202). The run then reports through /internal/runs/:runId/events. */
export async function startAgentRun(env: Env, input: StartAgentRun): Promise<void> {
  const res = await env.AGENT.getByName(input.rigId).fetch(new Request("http://agent/runs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  }));
  if (res.status === 202) {
    await res.body?.cancel();
    return;
  }
  const detail = `agent container ${res.status}: ${(await res.text()).slice(0, 300)}`;
  throw new HubError(res.status === 409 ? "busy" : "internal", detail);
}
