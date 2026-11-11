// Lane C. Stops whatever is executing a run: the rig's AgentContainer (agent/repair) or the RecipeRunWorkflow (recipe).
import type { Run } from "@esp-auto/contracts";
import type { Env } from "../env.js";

/** Best effort: a container that isn't running or a workflow instance that doesn't exist is ignored. */
export async function cancelRunExecution(env: Env, run: Run): Promise<void> {
  try {
    if (run.kind === "recipe") {
      await (await env.RECIPE_RUN.get(run.id)).terminate();
    } else {
      const res = await env.AGENT.getByName(run.rigId).fetch(
        new Request(`http://agent/runs/${encodeURIComponent(run.id)}/cancel`, { method: "POST" }));
      await res.body?.cancel();
    }
  } catch (e) {
    console.warn("cancelRunExecution", run.id, e instanceof Error ? e.message : e);
  }
}
