import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { HubError, type RigStatus, type RunEvent, type StartAgentRun } from "@phonepilot/contracts";
import { FakeHub } from "@phonepilot/core/testing";
import { describe, expect, it } from "vitest";
import { promptText } from "../src/prompt.js";
import { agentEffort, agentFallbackModel, agentModel, approvalsEnabled, DEFAULT_WORKSPACE, IDLE_LIMIT_MS, MAX_TURNS, placementNote, pointerModeFor,
  type QueryFn, RUN_LIMIT_MS, RunStop, runAgent, sdkEnv, statusForPhone, usageLine, usesClaudeLogin, workspaceDir } from "../src/runner.js";
import { RunState } from "../src/tools/state.js";

const input: StartAgentRun = { runId: "run_01", rigId: "rig_01", kind: "agent", prompt: "Open Settings", platform: "ios" };

const assistant = (text: string) => ({ type: "assistant", message: { content: [{ type: "text", text }] }, parent_tool_use_id: null }) as unknown as SDKMessage;
const result = (subtype: "success" | "error_max_turns" | "error_during_execution" | "error_max_budget_usd", text = "done", total_cost_usd = 0.0123,
  errors: string[] = []) =>
  ({ type: "result", subtype, result: text, is_error: subtype !== "success", num_turns: 1, errors, total_cost_usd }) as unknown as SDKMessage;

/** The system prompt a query got, as the model reads it. */
const sys = (o: Options) => promptText(o.systemPrompt as string[]);

function fakeQuery(script: (opts: Options) => AsyncGenerator<SDKMessage>) {
  const seen: { prompt: string; options: Options }[] = [];
  const q: QueryFn = ({ prompt, options }) => {
    seen.push({ prompt: prompt as string, options: options! });
    return script(options!);
  };
  return { q, seen };
}

function collect() {
  const events: RunEvent[] = [];
  return { events, sink: async (ev: RunEvent) => void events.push(ev) };
}

/** Calls a phone tool the way the SDK would, through the run's in-process MCP server. */
async function callTool(o: Options, name: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const tools = (o.mcpServers!.phone as unknown as { instance: { _registeredTools: Record<string, { handler: (a: unknown, e: unknown) => Promise<unknown> }> } })
    .instance._registeredTools;
  return tools[name]!.handler(args, {});
}

describe("budgets", () => {
  it("are runaway guards well above any real task: 300 turns, 3 hours; the idle limit stays at 5 min", () => {
    expect(MAX_TURNS).toBe(300);
    expect(RUN_LIMIT_MS).toBe(3 * 60 * 60_000);
    expect(IDLE_LIMIT_MS).toBe(5 * 60_000);
  });
});

describe("runAgent posts the AI's actions", () => {
  it("each action reaches the events as `action`, in order, before done; the action does not wait for the post", async () => {
    const posted: RunEvent[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let tapReturned = false;
    const { q } = fakeQuery(async function* (opts) {
      await callTool(opts, "screen");
      await callTool(opts, "tap", { x: 100, y: 100 });
      tapReturned = true;
      await callTool(opts, "system", { action: "home" });
      release();
      yield result("success");
    });
    const hub = new FakeHub([{ w: 512, h: 1024 }]);
    const out = await runAgent(input, { hub, signal: new AbortController().signal, queryImpl: q,
      events: async (ev) => {
        // The first action post hangs until the run is nearly over: the tool calls must not wait for it.
        if (ev.type === "action" && !posted.some((e) => e.type === "action")) await gate;
        posted.push(ev);
      } });
    expect(tapReturned).toBe(true);
    expect(out.outcome).toBe("succeeded");
    expect(posted.filter((e) => e.type === "action")).toEqual([
      { type: "action", action: { op: "tap", x: 100 / 512, y: 100 / 1024 }, ok: true },
      { type: "action", action: { op: "system", action: "home" }, ok: true },
    ]);
    expect(posted.at(-1)).toMatchObject({ type: "done", outcome: "succeeded" });
  });

  it("a failed post is logged and ignored", async () => {
    const { q } = fakeQuery(async function* (opts) {
      await callTool(opts, "screen");
      const r = await callTool(opts, "tap", { x: 10, y: 10 }) as { isError?: boolean };
      expect(r.isError).toBeFalsy();
      yield result("success");
    });
    const kinds: string[] = [];
    const out = await runAgent(input, { hub: new FakeHub([{ w: 512, h: 1024 }]), signal: new AbortController().signal, queryImpl: q,
      events: async (ev) => {
        kinds.push(ev.type);
        if (ev.type === "action") throw new Error("worker down");
      } });
    expect(out.outcome).toBe("succeeded");
    expect(kinds.at(-1)).toBe("done");
  });
});

describe("runAgent", () => {
  it("emits status running then done, and forwards assistant text as agent_text", async () => {
    const { q } = fakeQuery(async function* () {
      yield assistant("Looking at the screen.");
      yield result("success", "Settings is open.");
    });
    const { events, sink } = collect();
    const out = await runAgent(input, { hub: new FakeHub(), events: sink, signal: new AbortController().signal, queryImpl: q });
    expect(out).toEqual({ outcome: "succeeded", summary: "Settings is open.", costUsd: 0.0123 });
    expect(events).toEqual([
      { type: "status", status: "running" },
      { type: "agent_text", text: "Looking at the screen." },
      { type: "done", outcome: "succeeded", summary: "Settings is open." },
    ]);
  });

  it("passes the agreed query options", async () => {
    const { q, seen } = fakeQuery(async function* () {
      yield result("success");
    });
    await runAgent(input, { hub: new FakeHub(), events: async () => {}, signal: new AbortController().signal, queryImpl: q });
    const o = seen[0]!.options;
    expect(o.model).toBe("claude-sonnet-5-5");
    expect(o.tools).toEqual(["WebSearch", "WebFetch"]);
    expect(Object.keys(o.mcpServers ?? {})).toEqual(["phone"]);
    expect(o.allowedTools).toEqual(["mcp__phone__*", "WebSearch", "WebFetch"]);
    expect(o.skills).toEqual(["recipes"]);
    expect(o.strictMcpConfig).toBe(true);
    expect(o.settings).toMatchObject({ disableClaudeAiConnectors: true, autoMemoryEnabled: false, disableBundledSkills: true });
    expect(o.env).toMatchObject({ CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" });
    expect(o.cwd).toBe(workspaceDir());
    expect(o.env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(o.settingSources).toEqual(["project"]);
    expect(o.maxTurns).toBe(300);
    expect(o.abortController).toBeInstanceOf(AbortController);
    expect(seen[0]!.prompt).toContain("Open Settings");
    expect(sys(o)).toContain("iOS");
    expect(o.env).toBeDefined();
    expect(o.effort).toBe("medium");
    expect(o.fallbackModel).toBe("claude-opus-5-5");
    expect(o.verbatimPrompts).toBe(true);
    expect(o.mcpServers!.phone).toMatchObject({ type: "sdk", name: "phone" });
  });

  it("the hub status's screen size fixes the run's view space before the model looks", async () => {
    const { q } = fakeQuery(async function* () {
      yield result("success");
    });
    const state = new RunState();
    const status = { rigId: "rig_01", paused: false, activeRunId: "run_01", bridge: { online: true, bleConnected: true, lastSeen: 1, mode: "touch" as const },
      phone: { online: true, platform: "android" as const, screen: { w: 1440, h: 3200 }, lastSeen: 1 } };
    await runAgent({ ...input, platform: "android" }, { hub: new FakeHub(), events: async () => {}, signal: new AbortController().signal, queryImpl: q, state, status });
    expect(state.view).toEqual({ w: 461, h: 1024 });
  });

  describe("runs by phone", () => {
    const byPhone: StartAgentRun = { runId: "run_03", rigId: "rig_01", phoneId: "ph_01", phoneName: "iQOO", kind: "agent", prompt: "Open Settings", platform: "android" };
    const hubStatus = (active: string): RigStatus => ({ rigId: "rig_01", paused: false, activeRunId: "run_03",
      bridge: { online: true, bleConnected: true, lastSeen: 1, mode: active === "ph_01" ? "touch" : "abs_mouse" },
      phone: { online: true, platform: active === "ph_01" ? "android" : "ios", screen: active === "ph_01" ? { w: 1440, h: 3200 } : { w: 1206, h: 2622 }, lastSeen: 1 },
      phones: [
        { id: "ph_01", name: "iQOO", platform: "android", online: true, active: active === "ph_01", lastSeen: 1 },
        { id: "ph_02", name: "iPhone", platform: "ios", online: true, active: active === "ph_02", lastSeen: 1 },
      ] });

    it("the prompt names the phone; the hub status of this phone fixes the view and pointer mode", async () => {
      const { q, seen } = fakeQuery(async function* () {
        yield result("success");
      });
      const state = new RunState();
      await runAgent(byPhone, { hub: new FakeHub(), events: async () => {}, signal: new AbortController().signal, queryImpl: q, state, status: hubStatus("ph_01") });
      expect(sys(seen[0]!.options)).toContain('Phone: the phone "iQOO" (Android).');
      expect(sys(seen[0]!.options)).toContain("Native screen 1440×3200");
      expect(state.view).toEqual({ w: 461, h: 1024 });
    });

    it("a hub status that describes another phone is ignored (not this phone's screen or mode)", async () => {
      expect(statusForPhone(byPhone, hubStatus("ph_02"))).toBeUndefined();
      expect(pointerModeFor(byPhone, statusForPhone(byPhone, hubStatus("ph_02")))).toBe("touch");
      const { q, seen } = fakeQuery(async function* () {
        yield result("success");
      });
      const state = new RunState();
      await runAgent(byPhone, { hub: new FakeHub(), events: async () => {}, signal: new AbortController().signal, queryImpl: q, state, status: hubStatus("ph_02") });
      expect(state.view).toBeUndefined();
      expect(sys(seen[0]!.options)).toContain("view W×H px (stated with your first look)");
    });

    it("a start from an older Worker (no phoneId), or an older hub (no phones list), keeps the status", () => {
      const legacy = { ...byPhone, phoneId: undefined, phoneName: undefined };
      delete legacy.phoneId;
      delete legacy.phoneName;
      expect(statusForPhone(legacy, hubStatus("ph_02"))).toEqual(hubStatus("ph_02"));
      const { phones: _phones, ...oldHub } = hubStatus("ph_02");
      expect(statusForPhone(byPhone, oldHub)).toEqual(oldHub);
      expect(statusForPhone(byPhone, undefined)).toBeUndefined();
    });

    it("a legacy start still runs, and its prompt speaks of the user's phone", async () => {
      const { q, seen } = fakeQuery(async function* () {
        yield result("success", "ok");
      });
      const out = await runAgent(input, { hub: new FakeHub(), events: async () => {}, signal: new AbortController().signal, queryImpl: q });
      expect(out.outcome).toBe("succeeded");
      expect(sys(seen[0]!.options)).toContain("Phone: the user's iOS phone.");
    });
  });

  /** Calls a tool on the run's in-process phone MCP server, as the SDK would. */
  const callTool = (o: Options, name: string, args: Record<string, unknown> = {}) =>
    (o.mcpServers!.phone as unknown as { instance: { _registeredTools: Record<string, { handler: (a: unknown, e: unknown) => Promise<unknown> }> } })
      .instance._registeredTools[name]!.handler(args, {});

  it("needs_clicker mid-run ends the run at once with a plain-English summary, whatever the model says next", async () => {
    const hub = new FakeHub([{ w: 512, h: 1024 }]);
    hub.onCommand = () => new HubError("needs_clicker", "the Clicker serves iPhone now");
    const { q } = fakeQuery(async function* (opts) {
      await callTool(opts, "screen");
      await callTool(opts, "tap", { x: 100, y: 200 });
      yield assistant("I will try again.");
      yield result("success", "Done.");
    });
    const { events, sink } = collect();
    const out = await runAgent(input, { hub, events: sink, signal: new AbortController().signal, queryImpl: q });
    const plain = "The Phonepilot Keyboard isn't attached to this phone any more. Attach it and try again.";
    expect(out).toMatchObject({ outcome: "failed", summary: plain });
    expect(events.at(-1)).toEqual({ type: "done", outcome: "failed", summary: plain });
    expect(events).not.toContainEqual({ type: "agent_text", text: "I will try again." });
    expect(hub.commands.filter((c) => c.op === "tap")).toHaveLength(1);
  });

  it("a RunStop for the Clicker without a detail still has a plain summary", async () => {
    const { q } = fakeQuery(async function* (opts) {
      yield assistant("working");
      await new Promise<void>((_, reject) => opts.abortController!.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    });
    const ctl = new AbortController();
    const p = runAgent(input, { hub: new FakeHub(), events: async () => {}, signal: ctl.signal, queryImpl: q });
    await new Promise((r) => setTimeout(r, 5));
    ctl.abort(new RunStop("clicker"));
    expect(await p).toMatchObject({ outcome: "failed", summary: "The Phonepilot Keyboard can't reach this phone any more, so the task was stopped. Check the Keyboard, then try again." });
  });

  it("an error result → done failed", async () => {
    const { q } = fakeQuery(async function* () {
      yield result("error_max_turns");
    });
    const { events, sink } = collect();
    const out = await runAgent(input, { hub: new FakeHub(), events: sink, signal: new AbortController().signal, queryImpl: q });
    expect(out.outcome).toBe("failed");
    expect(events.at(-1)).toMatchObject({ type: "done", outcome: "failed" });
  });

  it("running out of turns says so in a plain sentence, never the raw result code", async () => {
    const { q } = fakeQuery(async function* () {
      yield result("error_max_turns");
    });
    const { events, sink } = collect();
    const out = await runAgent(input, { hub: new FakeHub(), events: sink, signal: new AbortController().signal, queryImpl: q });
    const sentence = `The AI used all ${MAX_TURNS} steps it gets for one task and stopped. Send it again to carry on from where it stopped.`;
    expect(sentence).toContain("300 steps");
    expect(out).toMatchObject({ outcome: "failed", summary: sentence });
    expect(events.at(-1)).toMatchObject({ type: "done", outcome: "failed", summary: sentence });
  });

  it("every other failed result gets a sentence too; an execution error keeps the SDK's message in brackets", async () => {
    const summaryOf = async (m: SDKMessage) => (await runAgent(input, { hub: new FakeHub(), events: async () => {}, signal: new AbortController().signal,
      queryImpl: fakeQuery(async function* () { yield m; }).q })).summary;
    expect(await summaryOf(result("error_during_execution", "", 0, ["boom"]))).toBe("The AI ran into an error and stopped (boom). Try again.");
    expect(await summaryOf(result("error_during_execution", "", 0, []))).toBe("The AI ran into an error and stopped. Try again.");
    expect(await summaryOf(result("error_max_budget_usd", "", 0, ["$5"])))
      .toBe("The task reached its spending limit and was stopped. Send it again to carry on from where it stopped.");
    for (const s of ["error_during_execution", "error_max_budget_usd"] as const) expect(await summaryOf(result(s, "", 0, ["x"]))).not.toMatch(/^error_/);
  });

  it("a thrown error → done failed with the message", async () => {
    const { q } = fakeQuery(async function* () {
      throw new Error("boom");
    });
    const { events, sink } = collect();
    const out = await runAgent(input, { hub: new FakeHub(), events: sink, signal: new AbortController().signal, queryImpl: q });
    expect(out).toMatchObject({ outcome: "failed", summary: "boom" });
    expect(events.at(-1)).toEqual({ type: "done", outcome: "failed", summary: "boom" });
  });

  it("cancel aborts and emits done cancelled", async () => {
    const { q } = fakeQuery(async function* (opts) {
      yield assistant("working");
      await new Promise<void>((_, reject) =>
        opts.abortController!.signal.addEventListener("abort", () => reject(new Error("aborted by user"))));
    });
    const ctl = new AbortController();
    const { events, sink } = collect();
    const p = runAgent(input, { hub: new FakeHub(), events: sink, signal: ctl.signal, queryImpl: q });
    await new Promise((r) => setTimeout(r, 5));
    ctl.abort();
    const out = await p;
    expect(out.outcome).toBe("cancelled");
    expect(events.at(-1)).toMatchObject({ type: "done", outcome: "cancelled" });
  });

  it("a cancel that came before the run started ends it cancelled without starting the SDK query", async () => {
    const { q, seen } = fakeQuery(async function* () {
      yield result("success", "should not run");
    });
    const ctl = new AbortController();
    ctl.abort();
    const { events, sink } = collect();
    const out = await runAgent(input, { hub: new FakeHub(), events: sink, signal: ctl.signal, queryImpl: q });
    expect(seen).toHaveLength(0);
    expect(out).toMatchObject({ outcome: "cancelled", summary: "You stopped this task." });
    expect(events.at(-1)).toEqual({ type: "done", outcome: "cancelled", summary: "You stopped this task." });
  });

  it("still finishes when posting an event fails", async () => {
    const { q } = fakeQuery(async function* () {
      yield result("success", "ok");
    });
    const out = await runAgent(input, {
      hub: new FakeHub(), signal: new AbortController().signal, queryImpl: q,
      events: async () => { throw new Error("worker down"); },
    });
    expect(out.outcome).toBe("succeeded");
  });

  it("the finish tool's outcome wins over the SDK result", async () => {
    const state = new RunState();
    const { q } = fakeQuery(async function* () {
      state.finish = { outcome: "failed", summary: "Settings is not installed" };
      yield result("success", "I could not do it.");
    });
    const { events, sink } = collect();
    const out = await runAgent(input, { hub: new FakeHub(), events: sink, signal: new AbortController().signal, queryImpl: q, state });
    expect(out).toMatchObject({ outcome: "failed", summary: "Settings is not installed" });
    expect(events.at(-1)).toEqual({ type: "done", outcome: "failed", summary: "Settings is not installed" });
  });

  it("a phone that never reconnected fails the run with that reason, even if the model did not call finish", async () => {
    const state = new RunState();
    const { q } = fakeQuery(async function* () {
      state.offline = { code: "phone_offline", summary: "phone_offline: the phone did not reconnect within 44 s" };
      yield result("success", "I could not reach the phone.");
    });
    const out = await runAgent(input, { hub: new FakeHub(), events: async () => {}, signal: new AbortController().signal, queryImpl: q, state });
    expect(out).toMatchObject({ outcome: "failed", summary: "phone_offline: the phone did not reconnect within 44 s" });
  });

  it("a runner shutdown ends the run as failed with a clear summary, not cancelled", async () => {
    const { q } = fakeQuery(async function* (opts) {
      yield assistant("working");
      await new Promise<void>((_, reject) => opts.abortController!.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    });
    const ctl = new AbortController();
    const { events, sink } = collect();
    const p = runAgent(input, { hub: new FakeHub(), events: sink, signal: ctl.signal, queryImpl: q });
    await new Promise((r) => setTimeout(r, 5));
    ctl.abort(new RunStop("shutdown"));
    const out = await p;
    expect(out.outcome).toBe("failed");
    expect(out.summary).toContain("The AI was stopped");
    expect(events.at(-1)).toMatchObject({ type: "done", outcome: "failed" });
  });

  it("the watchdog fails a run that makes no progress", async () => {
    const { q } = fakeQuery(async function* (opts) {
      yield assistant("working");
      await new Promise<void>((_, reject) => opts.abortController!.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    });
    const { events, sink } = collect();
    const out = await runAgent(input, { hub: new FakeHub(), events: sink, signal: new AbortController().signal, queryImpl: q,
      watchdog: { idleMs: 40, everyMs: 10 } });
    expect(out.outcome).toBe("failed");
    expect(out.summary).toMatch(/made no progress/);
    expect(events.at(-1)).toMatchObject({ type: "done", outcome: "failed" });
  });

  it("the watchdog stops a run at its overall limit even while it is busy", async () => {
    const { q } = fakeQuery(async function* (opts) {
      while (!opts.abortController!.signal.aborted) {
        yield assistant("still going");
        await new Promise((r) => setTimeout(r, 5));
      }
      throw new Error("aborted");
    });
    const out = await runAgent(input, { hub: new FakeHub(), events: async () => {}, signal: new AbortController().signal, queryImpl: q,
      watchdog: { idleMs: 10_000, limitMs: 60, everyMs: 10 } });
    expect(out).toMatchObject({ outcome: "failed" });
    expect(out.summary).toMatch(/limit/);
  });

  it("registers the phone MCP server with an sdk instance", async () => {
    const { q, seen } = fakeQuery(async function* () {
      yield result("success");
    });
    await runAgent(input, { hub: new FakeHub(), events: async () => {}, signal: new AbortController().signal, queryImpl: q });
    expect(seen[0]!.options.mcpServers!.phone).toMatchObject({ type: "sdk", name: "phone" });
  });

  /** Tool names on the in-process phone MCP server (the SDK keeps them on the McpServer instance). */
  const phoneTools = (o: Options) => Object.keys((o.mcpServers!.phone as unknown as { instance: { _registeredTools: object } }).instance._registeredTools);

  async function withApprovalsEnv<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
    const before = process.env.REQUIRE_APPROVALS;
    if (value === undefined) delete process.env.REQUIRE_APPROVALS;
    else process.env.REQUIRE_APPROVALS = value;
    try {
      return await fn();
    } finally {
      if (before === undefined) delete process.env.REQUIRE_APPROVALS;
      else process.env.REQUIRE_APPROVALS = before;
    }
  }

  it("approvals are off unless REQUIRE_APPROVALS=1", () => {
    expect(approvalsEnabled({})).toBe(false);
    expect(approvalsEnabled({ REQUIRE_APPROVALS: "0" })).toBe(false);
    expect(approvalsEnabled({ REQUIRE_APPROVALS: "true" })).toBe(false);
    expect(approvalsEnabled({ REQUIRE_APPROVALS: "1" })).toBe(true);
  });

  it("by default: no approval hook, no request_approval tool, no approval wording in the prompt", async () => {
    const { q, seen } = fakeQuery(async function* () {
      yield result("success");
    });
    await withApprovalsEnv(undefined, () =>
      runAgent(input, { hub: new FakeHub(), events: async () => {}, signal: new AbortController().signal, queryImpl: q }));
    const o = seen[0]!.options;
    expect(o.hooks?.PreToolUse ?? []).toEqual([]);
    expect(phoneTools(o)).not.toContain("request_approval");
    expect(phoneTools(o)).toContain("tap");
    expect(sys(o)).not.toContain("request_approval");
  });

  it("with REQUIRE_APPROVALS=1: the approval gate is a blocking PreToolUse hook and request_approval is offered", async () => {
    const { q, seen } = fakeQuery(async function* () {
      yield result("success");
    });
    await withApprovalsEnv("1", () =>
      runAgent(input, { hub: new FakeHub(), events: async () => {}, signal: new AbortController().signal, queryImpl: q }));
    const o = seen[0]!.options;
    const pre = o.hooks?.PreToolUse;
    expect(pre).toHaveLength(1);
    expect(pre![0]!.hooks).toHaveLength(1);
    expect(pre![0]!.onFailure).toBe("block");
    expect(phoneTools(o)).toContain("request_approval");
    expect(sys(o)).toContain("request_approval");
  });

  it("a runner stop (watchdog) ends a pending approval wait, not only the user's cancel", async () => {
    let polls = 0;
    const signals: (AbortSignal | undefined)[] = [];
    const api = {
      saveRecipe: async () => { throw new Error("unused"); },
      createApproval: async () => ({ approvalId: "ap_1" }),
      // Never decided; gives up as "denied" after many polls so a broken wait fails the test instead of hanging it.
      waitApproval: async (_id: string, _ms: number, signal?: AbortSignal) => {
        signals.push(signal);
        await new Promise((r) => setTimeout(r, 5));
        return { status: ++polls >= 60 ? "denied" as const : "pending" as const };
      },
    };
    let approval: unknown;
    const { q } = fakeQuery(async function* (opts) {
      approval = await callTool(opts, "request_approval", { summary: "Send 'hello' to Mom" });
      yield result("success", "Done.");
    });
    const out = await withApprovalsEnv("1", () => runAgent(input, { hub: new FakeHub(), events: async () => {}, signal: new AbortController().signal,
      queryImpl: q, api, watchdog: { limitMs: 40, everyMs: 10 } }));
    expect(approval).toMatchObject({ isError: true, content: [{ type: "text", text: "approval_denied: the run was cancelled" }] });
    expect(polls).toBeLessThan(60);
    expect(signals[0]?.reason).toBeInstanceOf(RunStop);
    expect(out).toMatchObject({ outcome: "failed" });
    expect(out.summary).toMatch(/limit/);
  });

  it("sdkEnv passes what Claude Code needs to find the user's login, never API keys, tokens, base URLs or the internal token", () => {
    const env = sdkEnv({ PATH: "/bin", HOME: "/Users/me", USER: "me", LOGNAME: "me", SHELL: "/bin/zsh", TMPDIR: "/tmp", LANG: "en_GB.UTF-8",
      LC_ALL: "C", TZ: "Europe/London", ANTHROPIC_API_KEY: "sk-1", ANTHROPIC_WORKSPACE_ID: "wrkspc_1", INTERNAL_TOKEN: "secret",
      HUB_BASE_URL: "https://h", ANTHROPIC_BASE_URL: "http://proxy", ANTHROPIC_AUTH_TOKEN: "x", CLAUDE_CODE_OAUTH_TOKEN: "y",
      ANTHROPIC_CUSTOM_HEADERS: "h: v", CLAUDECODE: "1" });
    expect(env).toEqual({ PATH: "/bin", HOME: "/Users/me", USER: "me", LOGNAME: "me", SHELL: "/bin/zsh", TMPDIR: "/tmp", LANG: "en_GB.UTF-8",
      LC_ALL: "C", TZ: "Europe/London", CLAUDE_AGENT_SDK_CLIENT_APP: "phonepilot-runner/0.2.0",
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
  });

  it("sdkEnv fills USER (the Keychain lookup needs it) when the service environment lacks it", () => {
    const env = sdkEnv({ PATH: "/bin", HOME: "/Users/me" });
    expect(env.USER).toBeTruthy();
    for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN", "INTERNAL_TOKEN"]) {
      expect(env).not.toHaveProperty(k);
    }
  });

  it("the default workspace is this checkout's agent/workspace; AGENT_WORKSPACE overrides it", () => {
    expect(DEFAULT_WORKSPACE.replace(/\\/g, "/")).toMatch(/\/agent\/workspace$/);
    const before = process.env.AGENT_WORKSPACE;
    try {
      delete process.env.AGENT_WORKSPACE;
      expect(workspaceDir()).toBe(DEFAULT_WORKSPACE);
      process.env.AGENT_WORKSPACE = "/tmp/ws";
      expect(workspaceDir()).toBe("/tmp/ws");
    } finally {
      if (before === undefined) delete process.env.AGENT_WORKSPACE;
      else process.env.AGENT_WORKSPACE = before;
    }
  });

  it("a network/region block adds where the runner's traffic leaves", async () => {
    const blocked = "API Error: Request blocked before it reached Anthropic's API (HTTP 403) · the network this request came from isn't allowed";
    const { q } = fakeQuery(async function* () {
      throw new Error(blocked);
    });
    const { events, sink } = collect();
    const out = await runAgent(input, { hub: new FakeHub(), events: sink, signal: new AbortController().signal, queryImpl: q,
      placement: async () => "runner egress colo=LHR loc=GB" });
    expect(out.summary).toBe(`${blocked} [runner egress colo=LHR loc=GB]`);
    expect(events.at(-1)).toMatchObject({ type: "done", outcome: "failed", summary: out.summary });
  });

  it("other failures don't look up the placement", async () => {
    const { q } = fakeQuery(async function* () {
      throw new Error("boom");
    });
    let asked = false;
    const out = await runAgent(input, { hub: new FakeHub(), events: async () => {}, signal: new AbortController().signal, queryImpl: q,
      placement: async () => ((asked = true), "x") });
    expect(out.summary).toBe("boom");
    expect(asked).toBe(false);
  });

  it("placementNote reads the egress colo and country from the Cloudflare trace", async () => {
    const fetchImpl = (async () => new Response("fl=1\nh=cloudflare.com\nip=203.0.113.9\ncolo=LHR\nloc=GB\nwarp=off\n")) as typeof fetch;
    expect(await placementNote(fetchImpl)).toBe("runner egress colo=LHR loc=GB");
    const down = (async () => { throw new Error("offline"); }) as typeof fetch;
    expect(await placementNote(down)).toBe("runner egress unknown");
  });

  it("effort defaults to medium; AGENT_EFFORT overrides it, and an unknown value keeps the default", () => {
    expect(agentEffort({})).toBe("medium");
    expect(agentEffort({ AGENT_EFFORT: " High " })).toBe("high");
    expect(agentEffort({ AGENT_EFFORT: "low" })).toBe("low");
    expect(agentEffort({ AGENT_EFFORT: "turbo" })).toBe("medium");
  });

  it("the fallback model defaults to Opus 5.5, AGENT_FALLBACK_MODEL overrides or turns it off, and it is never the main model", () => {
    expect(agentFallbackModel("claude-sonnet-5-5", {})).toBe("claude-opus-5-5");
    expect(agentFallbackModel("claude-sonnet-5-5", { AGENT_FALLBACK_MODEL: "claude-sonnet-5" })).toBe("claude-sonnet-5");
    for (const off of ["none", "OFF", "0"]) expect(agentFallbackModel("claude-sonnet-5-5", { AGENT_FALLBACK_MODEL: off })).toBeUndefined();
    expect(agentFallbackModel("claude-opus-5-5", {})).toBeUndefined();
  });

  it("logs turns, time, tokens and the cache hit rate, and never throws on a result without usage", () => {
    const line = usageLine({ type: "result", subtype: "success", num_turns: 7, duration_ms: 41000, duration_api_ms: 30000, total_cost_usd: 0.2,
      usage: { input_tokens: 1000, cache_read_input_tokens: 8000, cache_creation_input_tokens: 1000, output_tokens: 900 },
      modelUsage: { "claude-sonnet-5-5": {} } } as never);
    expect(line).toBe("turns 7 duration_ms 41000 api_ms 30000 input 1000 cache_read 8000 cache_write 1000 output 900 cache_hit 80% "
      + "models claude-sonnet-5-5 cost_usd 0.2");
    expect(usageLine({ type: "result", subtype: "success", num_turns: 1, total_cost_usd: 0 } as never)).toContain("cache_hit 0%");
  });

  it("the model defaults to Sonnet 5.5 and AGENT_MODEL overrides it", () => {
    expect(agentModel({})).toBe("claude-sonnet-5-5");
    expect(agentModel({ AGENT_MODEL: "  " })).toBe("claude-sonnet-5-5");
    expect(agentModel({ AGENT_MODEL: "claude-opus-5-5" })).toBe("claude-opus-5-5");
  });

  it("passes AGENT_MODEL to the query", async () => {
    const { q, seen } = fakeQuery(async function* () {
      yield result("success");
    });
    const before = process.env.AGENT_MODEL;
    process.env.AGENT_MODEL = "claude-opus-5-5";
    try {
      await runAgent(input, { hub: new FakeHub(), events: async () => {}, signal: new AbortController().signal, queryImpl: q });
    } finally {
      if (before === undefined) delete process.env.AGENT_MODEL;
      else process.env.AGENT_MODEL = before;
    }
    expect(seen[0]!.options.model).toBe("claude-opus-5-5");
  });

  it("usesClaudeLogin accepts only the claude.ai login sources ('none', legacy 'oauth')", () => {
    for (const ok of ["none", "oauth"]) expect(usesClaudeLogin(ok)).toBe(true);
    for (const key of ["ANTHROPIC_API_KEY", "apiKeyHelper", "/login managed key", "user", "project", "org", "temporary", "something-new", undefined]) {
      expect(usesClaudeLogin(key)).toBe(false);
    }
  });

  const init = (apiKeySource: string) =>
    ({ type: "system", subtype: "init", session_id: "s1", model: "m", apiKeySource, tools: [] }) as unknown as SDKMessage;

  it("a run whose init shows an API key is stopped as failed with a clear summary, before any work", async () => {
    let afterInit = false;
    const { q, seen } = fakeQuery(async function* () {
      yield init("ANTHROPIC_API_KEY");
      afterInit = true;
      yield assistant("working");
      yield result("success");
    });
    const { events, sink } = collect();
    const out = await runAgent(input, { hub: new FakeHub(), events: sink, signal: new AbortController().signal, queryImpl: q });
    expect(out.outcome).toBe("failed");
    expect(out.summary).toContain("using an API key (ANTHROPIC_API_KEY) instead of your Claude login");
    expect(out.summary).toContain("remove ANTHROPIC_API_KEY");
    expect(afterInit).toBe(false);
    expect(seen[0]!.options.abortController!.signal.aborted).toBe(true);
    expect(events.filter((e) => e.type === "agent_text")).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: "done", outcome: "failed" });
  });

  it("apiKeyHelper and a Console /login key are API keys too", async () => {
    for (const source of ["apiKeyHelper", "/login managed key"]) {
      const { q } = fakeQuery(async function* () {
        yield init(source);
        yield result("success");
      });
      const out = await runAgent(input, { hub: new FakeHub(), events: async () => {}, signal: new AbortController().signal, queryImpl: q });
      expect(out).toMatchObject({ outcome: "failed" });
      expect(out.summary).toContain(`(${source})`);
    }
  });

  it("the claude.ai login (apiKeySource 'none') runs normally", async () => {
    const { q } = fakeQuery(async function* () {
      yield init("none");
      yield result("success", "ok");
    });
    const out = await runAgent(input, { hub: new FakeHub(), events: async () => {}, signal: new AbortController().signal, queryImpl: q });
    expect(out).toMatchObject({ outcome: "succeeded", summary: "ok" });
  });

});
