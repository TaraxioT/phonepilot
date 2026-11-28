// Lane A. Starts an agent or repair run on the local agent runner (AgentRunner DO). Cancel lives in routes/cancel.ts (lane C).
import { RUNNER_DO_NAME, type StartAgentRun } from "@phonepilot/contracts";
import type { Env } from "../env.js";

/**
 * Resolves once the local runner accepted the run. The run then reports through /internal/runs/:runId/events.
 * Rejects with a HubError (code as message prefix over RPC): runner_offline when no runner is connected, busy when the
 * runner already has a run on that rig, timeout when it didn't answer.
 */
export async function startAgentRun(env: Env, input: StartAgentRun): Promise<void> {
  await env.AGENT_RUNNER.getByName(RUNNER_DO_NAME).startRun(input);
}
