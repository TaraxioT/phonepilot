// One Agent SDK session for one run. Emits RunEvents; always ends with exactly one `done`.
import { type Options, query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { HubClient, PointerMode, RigStatus, RunEvent, StartAgentRun } from "@esp-auto/contracts";
import type { InternalApi } from "./internalApi.js";
import { makeApprovalHook, makeRequestApprovalTool } from "./hooks/approval.js";
import { buildSystemPrompt } from "./prompt.js";
import { createPhoneServer } from "./tools/phoneServer.js";
import { RunState } from "./tools/state.js";

/** A model suited to everyday phone tasks; AGENT_MODEL (container env) overrides it. */
export const DEFAULT_MODEL = "claude-sonnet-5-5";
export const agentModel = (env: NodeJS.ProcessEnv = process.env): string => env.AGENT_MODEL?.trim() || DEFAULT_MODEL;
/** Agent SDK cwd: skills live in .claude/skills here. The container image copies agent/workspace to the default. */
export const workspaceDir = (): string => process.env.AGENT_WORKSPACE ?? "/home/node/workspace";
export const MAX_TURNS = 60;

export type Outcome = "succeeded" | "failed" | "cancelled";
export type QueryFn = (params: { prompt: string; options?: Options }) => AsyncIterable<SDKMessage>;

export interface RunDeps {
  hub: HubClient;
  events: (ev: RunEvent) => Promise<void>;
  signal: AbortSignal;
  queryImpl?: QueryFn;
  /** Worker /internal/* calls beyond the hub (recipes, approvals). Missing in unit tests. */
  api?: Pick<InternalApi, "saveRecipe" | "createApproval" | "waitApproval">;
  /** Rig status at start; fills the pointer mode. */
  status?: RigStatus;
  state?: RunState;
  /** Where the container runs and where its traffic leaves; looked up only when the API blocks the network. */
  placement?: () => Promise<string>;
}

/** The API's answer when it refuses the network a request came from (region, VPN, proxy or hosting network). */
const NETWORK_BLOCKED = /HTTP 403|network this request came from isn't allowed|unsupported region/i;

/** Cloudflare sets CLOUDFLARE_LOCATION/REGION/COUNTRY_A2 in containers; the trace shows the egress colo and country. */
export async function placementNote(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): Promise<string> {
  const where = [env.CLOUDFLARE_LOCATION, env.CLOUDFLARE_REGION, env.CLOUDFLARE_COUNTRY_A2].filter(Boolean).join(" ") || "unknown";
  let egress = "unknown";
  try {
    const trace = await (await fetchImpl("https://cloudflare.com/cdn-cgi/trace", { signal: AbortSignal.timeout(3000) })).text();
    egress = trace.split("\n").filter((l) => /^(colo|loc)=/.test(l)).join(" ") || "unknown";
  } catch {
    // keep "unknown"
  }
  return `container ${where}, egress ${egress}`;
}

const notConfigured = async (): Promise<never> => {
  throw new Error("internal: no Worker API in this run");
};

/** Variables the Claude Code subprocess may see. Everything else (host auth, ANTHROPIC_BASE_URL, INTERNAL_TOKEN) stays out. */
const SDK_ENV_KEYS = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "TZ", "ANTHROPIC_API_KEY"] as const;

/** The SDK's `env` option replaces the subprocess environment, so the CLI authenticates with ANTHROPIC_API_KEY only. */
export function sdkEnv(from: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of SDK_ENV_KEYS) if (from[k]) env[k] = from[k]!;
  env.CLAUDE_AGENT_SDK_CLIENT_APP = "esp-auto-agent/0.1.0";
  // A key not scoped to a workspace needs the workspace on every request; Claude Code sends ANTHROPIC_CUSTOM_HEADERS.
  const workspace = from.ANTHROPIC_WORKSPACE_ID?.trim();
  if (workspace) env.ANTHROPIC_CUSTOM_HEADERS = `anthropic-workspace-id: ${workspace}`;
  return env;
}

/** The bridge's current mode, else the platform default (Android digitizer, iOS absolute mouse pending S1). */
export function pointerModeFor(input: StartAgentRun, status?: RigStatus): PointerMode {
  return status?.bridge.mode ?? (input.platform === "android" ? "touch" : "abs_mouse");
}

export async function runAgent(input: StartAgentRun, deps: RunDeps): Promise<{ outcome: Outcome; summary: string; costUsd?: number }> {
  const emit = async (ev: RunEvent) => {
    try {
      await deps.events(ev);
    } catch (e) {
      console.error("run", input.runId, "event", ev.type, "not delivered:", e instanceof Error ? e.message : e);
    }
  };
  const abortController = new AbortController();
  const onAbort = () => abortController.abort();
  deps.signal.addEventListener("abort", onAbort, { once: true });

  let outcome: Outcome = "failed";
  let summary = "the agent ended without a result";
  let costUsd: number | undefined;
  try {
    await emit({ type: "status", status: "running" });
    const state = deps.state ?? new RunState();
    const phone = createPhoneServer({
      input, hub: deps.hub, state, pointerMode: pointerModeFor(input, deps.status),
      notify: (text) => emit({ type: "agent_text", text }),
      api: { saveRecipe: deps.api ? (r) => deps.api!.saveRecipe(r) : notConfigured },
      extraTools: [makeRequestApprovalTool({
        input, state, events: emit, signal: deps.signal,
        api: deps.api ?? { createApproval: notConfigured, waitApproval: notConfigured },
      })],
    });
    const options: Options = {
      model: agentModel(),
      systemPrompt: buildSystemPrompt(input, deps.status),
      tools: [],
      mcpServers: { phone },
      allowedTools: ["mcp__phone__*"],
      skills: "all",
      permissionMode: "dontAsk",
      cwd: workspaceDir(),
      env: sdkEnv(),
      settingSources: ["project"],
      maxTurns: MAX_TURNS,
      abortController,
      hooks: { PreToolUse: [{ hooks: [makeApprovalHook(state)], onFailure: "block" }] },
    };
    for await (const m of (deps.queryImpl ?? query)({ prompt: input.prompt, options })) {
      if (m.type === "system" && m.subtype === "init") {
        console.log("run", input.runId, "session", m.session_id, "model", m.model, "auth", m.apiKeySource, "tools", m.tools.length);
      } else if (m.type === "assistant" && m.parent_tool_use_id === null) {
        const text = m.message.content.flatMap((b) => (b.type === "text" && b.text.trim() ? [b.text] : [])).join("\n");
        if (text) await emit({ type: "agent_text", text });
      } else if (m.type === "result") {
        costUsd = m.total_cost_usd;
        console.log("run", input.runId, "result", m.subtype, "turns", m.num_turns, "cost_usd", m.total_cost_usd);
        if (m.subtype === "success") {
          outcome = "succeeded";
          summary = m.result;
        } else {
          outcome = "failed";
          summary = [m.subtype, ...m.errors].join(": ");
        }
      }
    }
    if (state.finish) ({ outcome, summary } = state.finish);
    // The phone or bridge never came back and the model ended without finish: say so instead of its last words.
    else if (state.offline) [outcome, summary] = ["failed", state.offline.summary];
    if (deps.signal.aborted) [outcome, summary] = ["cancelled", "cancelled by the user"];
  } catch (e) {
    if (deps.signal.aborted) [outcome, summary] = ["cancelled", "cancelled by the user"];
    else [outcome, summary] = ["failed", e instanceof Error ? e.message : String(e)];
  } finally {
    deps.signal.removeEventListener("abort", onAbort);
  }
  if (outcome === "failed" && NETWORK_BLOCKED.test(summary)) {
    const note = await (deps.placement ?? placementNote)().catch(() => "placement unknown");
    console.error("run", input.runId, "API refused this network:", note);
    summary = `${summary} [${note}]`;
  }
  await emit({ type: "done", outcome, summary });
  return costUsd === undefined ? { outcome, summary } : { outcome, summary, costUsd };
}
