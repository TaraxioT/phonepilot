// Lane C. Stops whatever is executing a run: the local agent runner (agent/repair) or the RecipeRunWorkflow (recipe).
import { RUNNER_DO_NAME, type Run } from "@phonepilot/contracts";
import type { Env } from "../env.js";

/** Best effort: a runner that isn't connected or a workflow instance that doesn't exist is ignored. */
export async function cancelRunExecution(env: Env, run: Run): Promise<void> {
  try {
    if (run.kind === "recipe") {
      await (await env.RECIPE_RUN.get(run.id)).terminate();
    } else {
      // The AgentRunner DO sends `cancel` to the runner if it is connected and stops watching the run.
      await env.AGENT_RUNNER.getByName(RUNNER_DO_NAME).cancelRun(run.id);
    }
  } catch (e) {
    console.warn("cancelRunExecution", run.id, e instanceof Error ? e.message : e);
  }
}
