// One Agent SDK session for one run. Emits RunEvents; always ends with exactly one `done`.
import { createHash } from "node:crypto";
import { userInfo } from "node:os";
import { fileURLToPath } from "node:url";
import { type ApiKeySource, type EffortLevel, type Options, query, type SDKMessage, type SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { MODE_FOR_PLATFORM, type PointerMode, type RigStatus, type RunEvent, type StartAgentRun } from "@phonepilot/contracts";
import type { AgentHub } from "./hubHttp.js";
import type { InternalApi } from "./internalApi.js";
import { type Chats } from "./conversation.js";
import { makeApprovalHook, makeRequestApprovalTool } from "./hooks/approval.js";
import { buildSystemPrompt, staticPrompt } from "./prompt.js";
import { phoneLabelOf } from "./runnerClient.js";
import { createPhoneServer } from "./tools/phoneServer.js";
import { RunState } from "./tools/state.js";
import { RUNNER_VERSION } from "./version.js";

/** A model suited to everyday phone tasks; AGENT_MODEL (runner env) overrides it. */
export const DEFAULT_MODEL = "claude-sonnet-5-5";
export const agentModel = (env: NodeJS.ProcessEnv = process.env): string => env.AGENT_MODEL?.trim() || DEFAULT_MODEL;

const EFFORTS: readonly EffortLevel[] = ["low", "medium", "high", "xhigh", "max"];
/**
 * Reasoning effort per run. Phone tasks are multistep tool use where every model turn is seconds the user watches;
 * Platform guidance for Sonnet 5.5 starts that kind of work at `medium` (its API default is `high`), which thinks less per
 * turn and finishes in fewer, faster turns. AGENT_EFFORT (runner env) overrides it; an unknown value keeps the default.
 */
export const DEFAULT_EFFORT: EffortLevel = "medium";
export function agentEffort(env: NodeJS.ProcessEnv = process.env): EffortLevel {
  const v = env.AGENT_EFFORT?.trim().toLowerCase();
  if (!v) return DEFAULT_EFFORT;
  if ((EFFORTS as readonly string[]).includes(v)) return v as EffortLevel;
  console.warn(`AGENT_EFFORT=${JSON.stringify(env.AGENT_EFFORT)} is not one of ${EFFORTS.join(", ")}; using ${DEFAULT_EFFORT}`);
  return DEFAULT_EFFORT;
}

/**
 * The model a run switches to when the main one is overloaded or unavailable, instead of failing. Claude Opus 5.5 reads
 * Sonnet 5.5's thinking blocks, so a switch mid-run keeps the earlier reasoning. AGENT_FALLBACK_MODEL (runner env)
 * overrides it; "none" turns it off. Never the main model itself.
 */
export const DEFAULT_FALLBACK_MODEL = "claude-opus-5-5";
export function agentFallbackModel(model: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const v = env.AGENT_FALLBACK_MODEL?.trim();
  const fallback = !v ? DEFAULT_FALLBACK_MODEL : /^(none|off|0)$/i.test(v) ? undefined : v;
  return fallback && fallback !== model ? fallback : undefined;
}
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
/**
 * Model turns per run. The owner keeps phones at home for the AI to work on, so long tasks are the point: the budget is a
 * runaway guard, not a task size limit (the idle watchdog catches a stuck run much sooner).
 */
export const MAX_TURNS = 300;
/**
 * Claude Code's own web tools, next to the phone server: research runs on the Mac in seconds instead of through Safari on
 * the phone. WebSearch and WebFetch only read the web; they cannot touch the phone, the Mac's files or any account.
 */
export const WEB_TOOLS = ["WebSearch", "WebFetch"] as const;
/** A short fingerprint of the agent's rules (static prompt and tools): a chat begun under other rules is not continued. */
export const rulesKey = (prompt: string): string =>
  createHash("sha256").update(prompt).update("\0").update(WEB_TOOLS.join(",")).digest("hex").slice(0, 12);
/** The skills a run can load: only recipes (on demand, when saving one); the user's own and bundled skills stay out. */
export const RUN_SKILLS = ["recipes"] as const;
/**
 * Flag-level settings for every run: keep the context to the phone job. No claude.ai connectors, no auto memory, no
 * bundled skills, no git workflow instructions.
 */
export const RUN_SETTINGS = {
  disableClaudeAiConnectors: true,
  autoMemoryEnabled: false,
  disableBundledSkills: true,
  includeGitInstructions: false,
} as const satisfies Options["settings"];
/** The run fails when nothing happens for this long (no SDK message, no tool starting or ending, no approval poll). */
export const IDLE_LIMIT_MS = 5 * 60_000;
/** Hard ceiling for one run, approval waits included: a runaway guard, set well above any real task. */
export const RUN_LIMIT_MS = 3 * 60 * 60_000;
/** The done event waits at most this long for action events still being posted, so the timeline keeps its order. */
export const ACTION_POSTS_WAIT_MS = 5000;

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
  if (stop.kind === "clicker") return stop.detail ?? "The Phonepilot Keyboard can't reach this phone any more, so the task was stopped. Check the Keyboard, then try again.";
  if (stop.kind === "stalled") return `The AI made no progress for ${Math.round(idleMs / 60_000)} min, so the task was stopped. Try again.`;
  const mins = Math.round(limitMs / 60_000);
  const limit = mins >= 120 && mins % 60 === 0 ? `${mins / 60} hour` : `${mins} min`;
  return `The task hit its ${limit} limit and was stopped. Send it again to carry on from where it stopped.`;
}

/**
 * The owner's sentence for an SDK result that is not a success (never the raw subtype). error_during_execution keeps the
 * SDK's own messages in brackets: they say what went wrong (a blocked network among them, see NETWORK_BLOCKED).
 */
export function failedResultSummary(subtype: Exclude<SDKResultMessage["subtype"], "success">, errors: readonly string[] = []): string {
  switch (subtype) {
    case "error_max_turns":
      return `The AI used all ${MAX_TURNS} steps it gets for one task and stopped. Send it again to carry on from where it stopped.`;
    case "error_max_budget_usd":
      return "The task reached its spending limit and was stopped. Send it again to carry on from where it stopped.";
    case "error_during_execution": {
      const detail = errors.map((e) => e.trim()).filter(Boolean).join("; ");
      return detail ? `The AI ran into an error and stopped (${detail}). Try again.` : "The AI ran into an error and stopped. Try again.";
    }
    default:
      return "The AI stopped without an answer. Try again.";
  }
}

export type Outcome = "succeeded" | "failed" | "cancelled";
export type QueryFn = (params: { prompt: string; options?: Options }) => AsyncIterable<SDKMessage>;

export interface RunDeps {
  hub: AgentHub;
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
  /** The phones' chats: a task continues the AI session of the phone's previous task. Missing: every task starts fresh. */
  chats?: Chats;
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
  // The phone AI gets no CLAUDE.md from anywhere: the user's own ~/.claude/CLAUDE.md is about their coding work, and it
  // was being added to every run (verified in a run transcript) whatever settingSources said.
  env.CLAUDE_CODE_DISABLE_CLAUDE_MDS = "1";
  // No auto-update checks, telemetry or error reporting from the per-run subprocess.
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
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

/**
 * One log line per run with what makes runs fast or slow: turns, wall and API time, tokens, and how much of the input the
 * prompt cache served (`cache_read` high and `input` low is the healthy shape).
 */
export function usageLine(m: SDKResultMessage): string {
  // Logging never fails a run: every field is read defensively.
  const u: Partial<SDKResultMessage["usage"]> = m.usage ?? {};
  const [input, read, write, output] = [u.input_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens, u.output_tokens].map((n) => n ?? 0);
  const total = input! + read! + write!;
  const hit = total > 0 ? Math.round((100 * read!) / total) : 0;
  return [`turns ${m.num_turns}`, `duration_ms ${m.duration_ms ?? "?"}`, `api_ms ${m.duration_api_ms ?? "?"}`, `input ${input}`,
    `cache_read ${read}`, `cache_write ${write}`, `output ${output}`, `cache_hit ${hit}%`,
    `models ${Object.keys(m.modelUsage ?? {}).join(",") || "?"}`, `cost_usd ${m.total_cost_usd}`].join(" ");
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
  // A cancel that came before the listener was attached never fires it.
  if (deps.signal.aborted) onAbort();
  const idleMs = deps.watchdog?.idleMs ?? IDLE_LIMIT_MS;
  const limitMs = deps.watchdog?.limitMs ?? RUN_LIMIT_MS;
  const startedAt = Date.now();
  const state = deps.state ?? new RunState();
  // Action events go out in order but are never awaited by the action itself; the done event waits for them (briefly).
  let actionPosts: Promise<void> = Promise.resolve();
  const postAction = (ev: RunEvent) => {
    actionPosts = actionPosts.then(() => emit(ev));
  };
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
      onAction: postAction,
      endRun: (text) => {
        console.warn("run", input.runId, "on", phoneLabelOf(input), "ends:", text);
        if (!abortController.signal.aborted) abortController.abort(new RunStop("clicker", text));
      },
      api: { saveRecipe: deps.api ? (r) => deps.api!.saveRecipe(r) : notConfigured },
      extraTools: approvals
        ? [makeRequestApprovalTool({
          // The run's own signal: a cancel and every RunStop (watchdog, Clicker lost, API key, shutdown) end the wait.
          input, state, events: emit, signal: abortController.signal,
          api: deps.api ?? { createApproval: notConfigured, waitApproval: notConfigured },
        })]
        : [],
    });
    const model = agentModel();
    const fallbackModel = agentFallbackModel(model);
    const options: Options = {
      model,
      ...(fallbackModel ? { fallbackModel } : {}),
      effort: agentEffort(),
      // Static rules, the cache boundary, then this run's facts (see prompt.ts).
      systemPrompt: buildSystemPrompt(input, status, { approvals }),
      // The task is text the user typed on a phone or the web: deliver it as written, never as a slash command or @file.
      verbatimPrompts: true,
      tools: [...WEB_TOOLS],
      mcpServers: { phone },
      allowedTools: ["mcp__phone__*", ...WEB_TOOLS],
      // Only the phone server: no MCP servers from user or project config, and none of the account's claude.ai
      // connectors, which otherwise arrive mid-run as dozens of deferred tools plus their instructions (and cost a turn).
      strictMcpConfig: true,
      settings: RUN_SETTINGS,
      skills: [...RUN_SKILLS],
      permissionMode: "dontAsk",
      cwd: workspaceDir(),
      env: sdkEnv(),
      settingSources: ["project"],
      maxTurns: MAX_TURNS,
      abortController,
      ...(approvals ? { hooks: { PreToolUse: [{ hooks: [makeApprovalHook(state)], onFailure: "block" as const }] } } : {}),
    };
    const rules = rulesKey(staticPrompt(input.platform, { approvals }));
    const chat = deps.chats?.continued(input, rules);
    if (chat) {
      console.log("run", input.runId, chat.link
        ? `continues the chat on ${phoneLabelOf(input)}: task ${chat.link.tasks + 1}, session ${chat.link.sessionId}, ${chat.link.contextTokens} tokens of context`
        : `starts a new chat on ${phoneLabelOf(input)} (${chat.why})`);
    }
    /** This run's session (from init), its context size at the last model call, and whether the model ever answered. */
    let sessionId: string | undefined;
    let contextTokens = 0;
    let answered = false;
    /** The SDK's cost for a resumed session covers the whole chat; this task's share is the rest. */
    let sessionCost: number | undefined;
    let priorCost = 0;
    const consume = async (opts: Options): Promise<void> => {
      // Stopped before the session started (a cancel that came with the start): no query at all.
      if (abortController.signal.aborted) return;
      for await (const m of (deps.queryImpl ?? query)({ prompt: input.prompt, options: opts })) {
        state.touch();
        if (abortController.signal.aborted) break;
        if (m.type === "system" && m.subtype === "init") {
          sessionId = m.session_id;
          console.log("run", input.runId, "session", m.session_id, "model", m.model, "apiKeySource", m.apiKeySource, "tools", m.tools.length, "effort", opts.effort, "fallback", opts.fallbackModel ?? "none");
          if (!usesClaudeLogin(m.apiKeySource)) {
            console.error("run", input.runId, "refusing to run on an API key: apiKeySource", m.apiKeySource);
            sessionId = undefined;
            abortController.abort(new RunStop("api_key", apiKeySummary(String(m.apiKeySource))));
            break;
          }
        } else if (m.type === "assistant" && m.parent_tool_use_id === null) {
          answered = true;
          const u = m.message.usage;
          if (u) contextTokens = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
          const text = m.message.content.flatMap((b) => (b.type === "text" && b.text.trim() ? [b.text] : [])).join("\n");
          if (text) await emit({ type: "agent_text", text });
        } else if (m.type === "result") {
          sessionCost = m.total_cost_usd;
          costUsd = Math.max(0, m.total_cost_usd - priorCost);
          console.log("run", input.runId, "result", m.subtype, usageLine({ ...m, total_cost_usd: costUsd }));
          if (m.subtype === "success") {
            outcome = "succeeded";
            summary = m.result;
          } else {
            outcome = "failed";
            summary = failedResultSummary(m.subtype, m.errors);
          }
        }
      }
    };
    if (chat?.link) {
      // A chat whose session cannot be resumed (its transcript was deleted, a CLI update changed the format) must not
      // cost the user the task: start a fresh chat instead. Nothing has reached the phone at that point.
      let resumeError: unknown;
      priorCost = chat.link.costUsd;
      try {
        await consume({ ...options, resume: chat.link.sessionId });
      } catch (e) {
        resumeError = e;
      }
      const resumeFailed = !answered && !state.finish && !stopped() && (resumeError !== undefined || outcome === "failed");
      if (resumeFailed) {
        const why = resumeError instanceof Error ? resumeError.message : resumeError !== undefined ? String(resumeError) : summary;
        console.warn("run", input.runId, `could not continue session ${chat.link.sessionId} (${why}); starting a new chat`);
        deps.chats!.forget(input);
        [outcome, summary, sessionId, costUsd, sessionCost, priorCost] = ["failed", "The AI stopped without an answer. Try again.", undefined, undefined, undefined, 0];
        await consume(options);
      } else if (resumeError !== undefined) {
        throw resumeError;
      }
    } else {
      await consume(options);
    }
    if (state.finish) ({ outcome, summary } = state.finish);
    // The phone or Clicker never came back and the model ended without finish: say so instead of its last words.
    else if (state.offline) [outcome, summary] = ["failed", state.offline.summary];
    const s = stopped();
    if (s) [outcome, summary] = s;
    if (sessionId && deps.chats) deps.chats.record(input, sessionId, contextTokens, sessionCost ?? priorCost, rules);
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
  let waitTimer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([actionPosts, new Promise<void>((r) => (waitTimer = setTimeout(r, ACTION_POSTS_WAIT_MS)))]);
  clearTimeout(waitTimer);
  await emit({ type: "done", outcome, summary });
  return costUsd === undefined ? { outcome, summary } : { outcome, summary, costUsd };
}
