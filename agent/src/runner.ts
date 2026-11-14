// One Agent SDK session for one run. Emits RunEvents; always ends with exactly one `done`.
import { userInfo } from "node:os";
import { fileURLToPath } from "node:url";
import { type ApiKeySource, type Options, query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { type HubClient, MODE_FOR_PLATFORM, type PointerMode, type RigStatus, type RunEvent, type StartAgentRun } from "@esp-auto/contracts";
import type { InternalApi } from "./internalApi.js";
import { makeApprovalHook, makeRequestApprovalTool } from "./hooks/approval.js";
import { buildSystemPrompt } from "./prompt.js";
import { phoneLabelOf } from "./runnerClient.js";
import { createPhoneServer } from "./tools/phoneServer.js";
import { RunState } from "./tools/state.js";
import { RUNNER_VERSION } from "./version.js";

/** A model suited to everyday phone tasks; AGENT_MODEL (runner env) overrides it. */
export const DEFAULT_MODEL = "claude-sonnet-5-5";
export const agentModel = (env: NodeJS.ProcessEnv = process.env): string => env.AGENT_MODEL?.trim() || DEFAULT_MODEL;
/**
 * User decision (2026-11-14): runs go straight through without an Approve/Deny step. REQUIRE_APPROVALS=1 in the runner
 * env turns the approval gate (PreToolUse hook), the request_approval tool and the prompt's approval section back on.
 */
export const approvalsEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => env.REQUIRE_APPROVALS?.trim() === "1";
/**
 * agent/workspace in this checkout, from src/runner.ts or the bundled dist/runner.mjs alike (both sit one level below
 * agent/). Agent SDK cwd: skills live in its .claude/skills.
 */
export const DEFAULT_WORKSPACE = fileURLToPath(new URL("../workspace", import.meta.url));
/** AGENT_WORKSPACE (runner env) overrides the checkout's agent/workspace. */
export const workspaceDir = (): string => process.env.AGENT_WORKSPACE?.trim() || DEFAULT_WORKSPACE;
export const MAX_TURNS = 60;
/** The run fails when nothing happens for this long (no SDK message, no tool starting or ending, no approval poll). */
export const IDLE_LIMIT_MS = 5 * 60_000;
/** Hard ceiling for one run, approval waits included. */
export const RUN_LIMIT_MS = 30 * 60_000;

/**
 * Why the runner stopped a run that the user did not cancel. Abort the run's signal with one of these
 * (`ctl.abort(new RunStop("shutdown"))`) to end it as failed with a clear summary instead of cancelled.
 */
export class RunStop extends Error {
  /** `clicker`: the phone lost its Clicker mid-run (needs_clicker, or it stayed offline); `detail` is the summary. */
  constructor(readonly kind: "shutdown" | "stalled" | "deadline" | "api_key" | "clicker", readonly detail?: string) {
    super(kind);
  }
}

function stopSummary(stop: RunStop, idleMs: number, limitMs: number): string {
  if (stop.kind === "shutdown") return "The AI was stopped (your Mac shut down or the AI restarted), so this task didn't finish. Send it again.";
  if (stop.kind === "api_key") return stop.detail ?? apiKeySummary("unknown");
  if (stop.kind === "clicker") return stop.detail ?? "The Clicker can't reach this phone any more, so the task was stopped. Check the Clicker, then try again.";
  if (stop.kind === "stalled") return `The AI made no progress for ${Math.round(idleMs / 60_000)} min, so the task was stopped. Try again.`;
  return `The task hit its ${Math.round(limitMs / 60_000)} min limit and was stopped. Try a smaller task.`;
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
  /**
   * Hub status at start; fills the pointer mode and fixes the view space from the phone's screen size. Ignored when it
   * describes another phone (see statusForPhone).
   */
  status?: RigStatus;
  state?: RunState;
  /** Where the runner's traffic leaves; looked up only when the API blocks the network. */
  placement?: () => Promise<string>;
  /** Watchdog limits (tests shrink them). */
  watchdog?: { idleMs?: number; limitMs?: number; everyMs?: number };
}

/** The API's answer when it refuses the network a request came from (region, VPN, proxy or hosting network). */
const NETWORK_BLOCKED = /HTTP 403|network this request came from isn't allowed|unsupported region/i;

/** The Cloudflare trace shows the colo and country the runner's traffic leaves from (a VPN changes it). */
export async function placementNote(fetchImpl: typeof fetch = fetch): Promise<string> {
  let egress = "unknown";
  try {
    const trace = await (await fetchImpl("https://cloudflare.com/cdn-cgi/trace", { signal: AbortSignal.timeout(3000) })).text();
    egress = trace.split("\n").filter((l) => /^(colo|loc)=/.test(l)).join(" ") || "unknown";
  } catch {
    // keep "unknown"
  }
  return `runner egress ${egress}`;
}

const notConfigured = async (): Promise<never> => {
  throw new Error("internal: no Worker API in this run");
};

/**
 * Variables the Claude Code subprocess may see. It authenticates with the user's own `claude auth login`, which it finds
 * under HOME (~/.claude) and, on macOS, in the login Keychain: the Keychain lookup needs USER (verified: without USER the
 * CLI reports loggedIn false). Everything else stays out, above all API keys, auth tokens, base URLs and INTERNAL_TOKEN.
 */
const SDK_ENV_KEYS = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LC_ALL", "TZ", "CLAUDE_CONFIG_DIR"] as const;
/** Never passed, whatever SDK_ENV_KEYS says (a guard against a careless edit above). */
const SDK_ENV_DENY = new Set(["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN", "INTERNAL_TOKEN",
  "ANTHROPIC_CUSTOM_HEADERS", "ANTHROPIC_WORKSPACE_ID"]);

/** The SDK's `env` option replaces the subprocess environment, so only the allow-list above reaches Claude Code. */
export function sdkEnv(from: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of SDK_ENV_KEYS) if (from[k] && !SDK_ENV_DENY.has(k)) env[k] = from[k]!;
  if (!env.USER) {
    try {
      env.USER = userInfo().username;
    } catch {
      // no passwd entry; the CLI will say it is not logged in
    }
  }
  env.CLAUDE_AGENT_SDK_CLIENT_APP = RUNNER_VERSION;
  return env;
}

/**
 * apiKeySource values (SDK ApiKeySource) that mean the user's claude.ai login: 'none' is what current CLIs report for a
 * claude.ai OAuth login (no API key in use); 'oauth' is a legacy member. 'ANTHROPIC_API_KEY', 'apiKeyHelper' and
 * '/login managed key' are API keys, and so are the legacy 'user' | 'project' | 'org' | 'temporary'. Anything not
 * listed here (including values a future CLI might add) fails the run: the runner must never bill an API key.
 */
const LOGIN_SOURCES: ReadonlySet<string> = new Set<ApiKeySource>(["none", "oauth"]);
export const usesClaudeLogin = (apiKeySource: string | undefined): boolean => apiKeySource !== undefined && LOGIN_SOURCES.has(apiKeySource);

export function apiKeySummary(source: string): string {
  return `The AI is using an API key (${source}) instead of your Claude login, so the task was stopped. On your Mac, remove ANTHROPIC_API_KEY ` +
    "(and any apiKeyHelper or Console key), run `claude auth login` with your Claude subscription, then restart the AI.";
}

/** The Clicker's current mode, else the platform default (Android digitizer, iOS absolute mouse). */
export function pointerModeFor(input: StartAgentRun, status?: RigStatus): PointerMode {
  return status?.bridge.mode ?? MODE_FOR_PLATFORM[input.platform];
}

/**
 * The hub status as it applies to the run's phone. `status.phone` (screen size) and `status.bridge.mode` describe the
 * phone the Clicker serves now; when the hub lists another phone as active, they are not this phone's, so the status is
 * dropped (the view is then fixed by the first look, the pointer mode by the platform). A start from an older Worker (no
 * phoneId) or an older hub (no phones list) keeps it.
 */
export function statusForPhone(input: StartAgentRun, status: RigStatus | undefined): RigStatus | undefined {
  if (!status || !input.phoneId || !status.phones) return status;
  const active = status.phones.find((p) => p.active);
  return active && active.id !== input.phoneId ? undefined : status;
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
  let summary = "The AI stopped without an answer. Try again.";
  let costUsd: number | undefined;
  /** A stopped run: the user's cancel, or a RunStop (runner shutdown, watchdog, API key guard, Clicker lost). */
  const stopped = (): [Outcome, string] | null => {
    if (!abortController.signal.aborted) return null;
    const r: unknown = abortController.signal.reason;
    return r instanceof RunStop ? ["failed", stopSummary(r, idleMs, limitMs)] : ["cancelled", "You stopped this task."];
  };
  const status = statusForPhone(input, deps.status);
  if (deps.status && !status) console.warn(`run ${input.runId}: the Clicker serves another phone, not ${phoneLabelOf(input)}; its status is ignored`);
  try {
    await emit({ type: "status", status: "running" });
    const approvals = approvalsEnabled();
    const phone = createPhoneServer({
      input, hub: deps.hub, state, pointerMode: pointerModeFor(input, status), signal: abortController.signal,
      ...(status?.phone.screen ? { screen: status.phone.screen } : {}),
      notify: (text) => emit({ type: "agent_text", text }),
      endRun: (text) => {
        console.warn("run", input.runId, "on", phoneLabelOf(input), "ends:", text);
        if (!abortController.signal.aborted) abortController.abort(new RunStop("clicker", text));
      },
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
      systemPrompt: buildSystemPrompt(input, status, { approvals }),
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
        console.log("run", input.runId, "session", m.session_id, "model", m.model, "apiKeySource", m.apiKeySource, "tools", m.tools.length);
        if (!usesClaudeLogin(m.apiKeySource)) {
          console.error("run", input.runId, "refusing to run on an API key: apiKeySource", m.apiKeySource);
          abortController.abort(new RunStop("api_key", apiKeySummary(String(m.apiKeySource))));
          break;
        }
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
    // The phone or Clicker never came back and the model ended without finish: say so instead of its last words.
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
