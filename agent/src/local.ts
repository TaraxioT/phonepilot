// Local runner entry point (dist/runner.mjs). Runs the Agent SDK on this Mac under the user's own `claude auth login`
// and takes start/cancel from the Worker over one outbound WebSocket (runnerClient.ts). Runs report through the
// Worker's /internal/* HTTP routes. Config: see config.ts (env, ~/.config/phonepilot/runner.env, internal-token file).
// No API key is ever used: sdkEnv() keeps ANTHROPIC_API_KEY & co. away from Claude Code, and a run whose apiKeySource
// shows an API key is stopped (runner.ts).
import { hostname } from "node:os";
import type { RigStatus } from "@phonepilot/contracts";
import { loadConfig } from "./config.js";
import { Chats, chatWindowMs, DEFAULT_CHAT_FILE } from "./conversation.js";
import { HttpHubClient } from "./hubHttp.js";
import { InternalApi } from "./internalApi.js";
import { KeepAwake } from "./keepAwake.js";
import { phoneLabelOf, RunnerClient } from "./runnerClient.js";
import { DEFAULT_WORKSPACE, RunStop, runAgent } from "./runner.js";
import { RunState } from "./tools/state.js";
import { RUNNER_VERSION } from "./version.js";

const SHUTDOWN_WAIT_MS = 8000;

const loaded = loadConfig({ defaultWorkspace: DEFAULT_WORKSPACE });
if (!loaded.ok) {
  console.error(`phonepilot runner: ${loaded.error}`);
  process.exit(1);
}
const config = loaded.config;

// The run code reads these from process.env; the env file may supply them.
for (const k of ["AGENT_MODEL", "AGENT_EFFORT", "AGENT_FALLBACK_MODEL", "AGENT_CHAT_MINUTES", "REQUIRE_APPROVALS"] as const) {
  const v = config.env[k];
  if (v !== undefined && process.env[k] === undefined) process.env[k] = v;
}
process.env.AGENT_WORKSPACE = config.workspace;

if (config.apiKeyIgnored) {
  console.warn("phonepilot runner: ANTHROPIC_API_KEY is set but ignored; runs use your `claude auth login` only.");
}
console.log(`${RUNNER_VERSION} on ${hostname()} · hub ${config.hubBaseUrl} · token from ${config.tokenSource}` +
  ` · workspace ${config.workspace}${config.envFile ? ` · env file ${config.envFile}` : ""}`);

const api = new InternalApi(config.hubBaseUrl, config.internalToken);
// Each phone's tasks are one chat: a task continues the AI session of the phone's previous task (conversation.ts).
const chats = new Chats(DEFAULT_CHAT_FILE, chatWindowMs());
console.log(`chats: a task continues its phone's chat for ${chatWindowMs() / 60_000} min after the last one · ${DEFAULT_CHAT_FILE}`);
const keepAwake = new KeepAwake({ log: (m) => console.log(m) });

const client = new RunnerClient({
  hubBaseUrl: config.hubBaseUrl,
  token: config.internalToken,
  version: RUNNER_VERSION,
  host: hostname(),
  onActiveChange: (n) => keepAwake.update(n),
  // A start names the phone (phoneId, phoneName) and the hub the server resolved for it (rigId): the /internal/rigs/*
  // routes take the hub; the phone is passed through to the run as is (an older Worker sends no phoneId).
  startRun: async (input, signal) => {
    // The run's tool state: the hub client queues on it what the person does on the phone by hand meanwhile
    // (USER_ACTIONS_HEADER), and the phone tools tell the AI.
    const state = new RunState();
    const hub = new HttpHubClient(api, input.rigId, input.runId, { onUserActions: (actions) => state.addOwnerActions(actions) });
    let status: RigStatus | undefined;
    try {
      status = await hub.status();
    } catch (e) {
      console.warn(`run ${input.runId}: status of ${phoneLabelOf(input)} unavailable:`, e instanceof Error ? e.message : e);
    }
    await runAgent(input, { hub, api, signal, chats, state, ...(status ? { status } : {}), events: (ev) => api.postEvent(input.runId, ev) });
  },
});
client.start();

// Logout, restart or launchctl bootout sends SIGTERM; Ctrl-C sends SIGINT. End active runs as failed (with their done
// events) instead of leaving them to time out. A second signal exits at once.
let stopping = false;
const shutdown = (sig: string) => {
  if (stopping) {
    console.log(`${sig} again: exiting now`);
    process.exit(1);
  }
  stopping = true;
  const n = client.activeRunIds.length;
  console.log(`${sig}: stopping${n ? ` ${n} active run(s)` : ""}`);
  // Close the socket first, so no new start is accepted while the active runs drain.
  client.stop();
  void client.stopAll(new RunStop("shutdown"), SHUTDOWN_WAIT_MS).finally(() => {
    keepAwake.release();
    process.exit(0);
  });
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
