// Container entry point. Env: ANTHROPIC_API_KEY (read by the Agent SDK), INTERNAL_TOKEN, HUB_BASE_URL, PORT; optional
// ANTHROPIC_WORKSPACE_ID, AGENT_MODEL and REQUIRE_APPROVALS (=1 turns the approval step back on).
import type { RigStatus } from "@esp-auto/contracts";
import { HttpHubClient } from "./hubHttp.js";
import { InternalApi } from "./internalApi.js";
import { RunStop, runAgent } from "./runner.js";
import { createAgentServer } from "./server.js";

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

const api = new InternalApi(required("HUB_BASE_URL"), required("INTERNAL_TOKEN"));
required("ANTHROPIC_API_KEY");

const port = Number(process.env.PORT ?? 8080);
const server = createAgentServer({
  startRun: async (input, signal) => {
    const hub = new HttpHubClient(api, input.rigId, input.runId);
    let status: RigStatus | undefined;
    try {
      status = await hub.status();
    } catch (e) {
      console.warn("run", input.runId, "rig status unavailable:", e instanceof Error ? e.message : e);
    }
    await runAgent(input, { hub, api, signal, ...(status ? { status } : {}), events: (ev) => api.postEvent(input.runId, ev) });
  },
});
server.listen(port, () => console.log(`agent listening on ${port}`));

// A redeploy or restart sends SIGTERM: end active runs as failed (with their done events) instead of vanishing.
process.once("SIGTERM", () => {
  console.log("SIGTERM: stopping active runs");
  void server.stopAll(new RunStop("shutdown"), 8000).finally(() => process.exit(0));
});
