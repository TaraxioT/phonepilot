// Container entry point. Env: ANTHROPIC_API_KEY (read by the Agent SDK), INTERNAL_TOKEN, HUB_BASE_URL, PORT.
import type { HubClient } from "@esp-auto/contracts";
import { InternalApi } from "./internalApi.js";
import { runAgent } from "./runner.js";
import { createAgentServer } from "./server.js";

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

const api = new InternalApi(required("HUB_BASE_URL"), required("INTERNAL_TOKEN"));
required("ANTHROPIC_API_KEY");

// Task A2 replaces this with HttpHubClient.
const noHub: HubClient = {
  sendCommand: async () => { throw new Error("not_implemented: phone tools arrive in task A2"); },
  getFrame: async () => { throw new Error("not_implemented: phone tools arrive in task A2"); },
  setClipboard: async () => { throw new Error("not_implemented: phone tools arrive in task A2"); },
};

const port = Number(process.env.PORT ?? 8080);
createAgentServer({
  startRun: async (input, signal) => {
    await runAgent(input, { hub: noHub, events: (ev) => api.postEvent(input.runId, ev), signal });
  },
}).listen(port, () => console.log(`agent listening on ${port}`));
