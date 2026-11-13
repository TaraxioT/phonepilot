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
/**
 * User decision (2026-11-14): runs go straight through without an Approve/Deny step. REQUIRE_APPROVALS=1 in the container
 * env turns the approval gate (PreToolUse hook), the request_approval tool and the prompt's approval section back on.
 */
export const approvalsEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => env.REQUIRE_APPROVALS?.trim() === "1";
/** Agent SDK cwd: skills live in .claude/skills here. The container image copies agent/workspace to the default. */
export const workspaceDir = (): string => process.env.AGENT_WORKSPACE ?? "/home/node/workspace";
export const MAX_TURNS = 60;
/** The run fails when nothing happens for this long (no SDK message, no tool starting or ending, no approval poll). */
export const IDLE_LIMIT_MS = 5 * 60_000;
/** Hard ceiling for one run, approval waits included. */
export const RUN_LIMIT_MS = 30 * 60_000;

/**
 * Why the container stopped a run that the user did not cancel. Abort the run's signal with one of these
 * (`ctl.abort(new RunStop("shutdown"))`) to end it as failed with a clear summary instead of cancelled.
 */
export class RunStop extends Error {
  constructor(readonly kind: "shutdown" | "stalled" | "deadline") {
    super(kind);
  }
}

function stopSummary(stop: RunStop, idleMs: number, limitMs: number): string {
  if (stop.kind === "shutdown") return "The agent container was stopped (a redeploy or restart) while the run was going; it did not finish.";
  if (stop.kind === "stalled") return `The run made no progress for ${Math.round(idleMs / 60_000)} min (the model or a tool stopped responding), so it was stopped.`;
  return `The run hit its ${Math.round(limitMs / 60_000)} min limit and was stopped.`;
}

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
  /** Watchdog limits (tests shrink them). */
  watchdog?: { idleMs?: number; limitMs?: number; everyMs?: number };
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
  const onAbort = () => abortController.abort(deps.signal.reason);
  deps.signal.addEventListener("abort", onAbort, { once: true });
  const idleMs = deps.watchdog?.idleMs ?? IDLE_LIMIT_MS;
  const limitMs = deps.watchdog?.limitMs ?? RUN_LIMIT_MS;
  const startedAt = Date.now();
  const state = deps.state ?? new RunState();
  state.touch(startedAt);
  // The watchdog: a run never hangs silently.
  const watchdog = setInterval(() => {
    if (abortController.signal.aborted) return;
    const now = Date.now();
    if (now - startedAt > limitMs) abortController.abort(new RunStop("deadline"));
    else if (now - state.lastProgressAt > idleMs) abortController.abort(new RunStop("stalled"));
  }, deps.watchdog?.everyMs ?? 15_000);

  let outcome: Outcome = "failed";
  let summary = "the agent ended without a result";
  let costUsd: number | undefined;
  /** A stopped run: the user's cancel, or a RunStop (container shutdown, watchdog). */
  const stopped = (): [Outcome, string] | null => {
    if (!abortController.signal.aborted) return null;
    const r: unknown = abortController.signal.reason;
    return r instanceof RunStop ? ["failed", stopSummary(r, idleMs, limitMs)] : ["cancelled", "cancelled by the user"];
  };
  try {
    await emit({ type: "status", status: "running" });
    const approvals = approvalsEnabled();
    const phone = createPhoneServer({
      input, hub: deps.hub, state, pointerMode: pointerModeFor(input, deps.status),
      notify: (text) => emit({ type: "agent_text", text }),
      api: { saveRecipe: deps.api ? (r) => deps.api!.saveRecipe(r) : notConfigured },
      extraTools: approvals
        ? [makeRequestApprovalTool({
          input, state, events: emit, signal: deps.signal,
          api: deps.api ?? { createApproval: notConfigured, waitApproval: notConfigured },
        })]
        : [],
    });
    const options: Options = {
      model: agentModel(),
      systemPrompt: buildSystemPrompt(input, deps.status, { approvals }),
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
      ...(approvals ? { hooks: { PreToolUse: [{ hooks: [makeApprovalHook(state)], onFailure: "block" as const }] } } : {}),
    };
    for await (const m of (deps.queryImpl ?? query)({ prompt: input.prompt, options })) {
      state.touch();
      if (abortController.signal.aborted) break;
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
    const s = stopped();
    if (s) [outcome, summary] = s;
  } catch (e) {
    [outcome, summary] = stopped() ?? ["failed", e instanceof Error ? e.message : String(e)];
  } finally {
    clearInterval(watchdog);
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
