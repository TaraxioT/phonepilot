import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { StartAgentRun } from "@phonepilot/contracts";
import { FakeHub } from "@phonepilot/core/testing";
import { describe, expect, it } from "vitest";
import { CHAT_CONTEXT_LIMIT, chatKey, Chats, chatWindowMs, DEFAULT_CHAT_MINUTES } from "../src/conversation.js";
import { promptText, staticPrompt } from "../src/prompt.js";
import { type QueryFn, rulesKey, runAgent } from "../src/runner.js";

/** The rules a run on the test phone (Android, no approvals) records, for chats seeded by hand. */
const RULES = rulesKey(staticPrompt("android"));
const task = (prompt: string, over: Partial<StartAgentRun> = {}): StartAgentRun =>
  ({ runId: `run_${prompt.length}`, rigId: "rig_01", phoneId: "ph_01", phoneName: "iQOO", kind: "agent", prompt, platform: "android", ...over });

const init = (session_id: string) => ({ type: "system", subtype: "init", session_id, model: "m", apiKeySource: "none", tools: [] }) as unknown as SDKMessage;
const assistant = (text: string, context = 5000) => ({ type: "assistant", parent_tool_use_id: null,
  message: { content: [{ type: "text", text }], usage: { input_tokens: 10, cache_read_input_tokens: context - 10, cache_creation_input_tokens: 0 } } }) as unknown as SDKMessage;
const result = (subtype: "success" | "error_during_execution", text = "done", errors: string[] = []) =>
  ({ type: "result", subtype, result: text, is_error: subtype !== "success", num_turns: 1, errors, total_cost_usd: 0.01 }) as unknown as SDKMessage;

/** A fake SDK: each query is answered by the script; resumed sessions keep their id, fresh ones get s1, s2, … */
function fakeSdk(script: (o: Options, n: number) => SDKMessage[] | Error) {
  const seen: Options[] = [];
  let fresh = 0;
  const q: QueryFn = ({ options }) => {
    seen.push(options!);
    const out = script(options!, seen.length);
    return (async function* () {
      if (out instanceof Error) throw out;
      for (const m of out) yield m.type === "system" ? init(options!.resume ?? `s${++fresh}`) : m;
    })();
  };
  return { q, seen };
}
const ok = (): SDKMessage[] => [init("?"), assistant("Done."), result("success")];
const run = (input: StartAgentRun, chats: Chats, q: QueryFn) =>
  runAgent(input, { hub: new FakeHub(), events: async () => {}, signal: new AbortController().signal, queryImpl: q, chats });

describe("chats", () => {
  it("a phone's next task continues the session of its previous one", async () => {
    let t = 1_000_000;
    const chats = new Chats(null, 60 * 60_000, () => t);
    const { q, seen } = fakeSdk(ok);
    await run(task("Send hi to George on WhatsApp"), chats, q);
    t += 5 * 60_000;
    await run(task("Send it to Anna too"), chats, q);
    expect(seen[0]!.resume).toBeUndefined();
    expect(seen[1]!.resume).toBe("s1");
    expect(chats.continued(task("x")).link).toMatchObject({ sessionId: "s1", tasks: 2, contextTokens: 5000 });
  });

  it("a chat begun under other rules (prompt or tools) is not continued", () => {
    const chats = new Chats(null, 60 * 60_000, () => 1);
    chats.record(task("a"), "s1", 100, 0, "rulesA");
    expect(chats.continued(task("b"), "rulesA").link?.sessionId).toBe("s1");
    expect(chats.continued(task("b"), "rulesB")).toEqual({ why: "the agent's rules changed since the last task" });
    chats.record(task("a"), "s0", 100);
    expect(chats.continued(task("b"), "rulesA").link).toBeUndefined();
  });

  it("the runner records the rules, so the next task under the same rules continues", async () => {
    const chats = new Chats(null, 60 * 60_000, () => 1);
    const { q, seen } = fakeSdk(ok);
    await run(task("first"), chats, q);
    await run(task("second"), chats, q);
    expect(seen[1]!.resume).toBe("s1");
    expect(chats.continued(task("x"), "other")).toEqual({ why: "the agent's rules changed since the last task" });
  });

  it("a continued task reports only its own cost (the SDK's figure covers the whole chat)", async () => {
    const chats = new Chats(null, 60 * 60_000, () => 1);
    const costs = [0.05, 0.06];
    const { q } = fakeSdk((_o, n) => [init("?"), assistant("Done."), { ...result("success"), total_cost_usd: costs[n - 1] } as SDKMessage]);
    expect((await run(task("first"), chats, q)).costUsd).toBeCloseTo(0.05);
    expect((await run(task("second"), chats, q)).costUsd).toBeCloseTo(0.01);
    expect(chats.continued(task("x")).link?.costUsd).toBeCloseTo(0.06);
  });

  it("each phone has its own chat; repair runs never join one", async () => {
    const chats = new Chats(null, 60 * 60_000, () => 1);
    const { q, seen } = fakeSdk(ok);
    await run(task("on iQOO"), chats, q);
    await run(task("on the iPhone", { phoneId: "ph_02", platform: "ios" }), chats, q);
    await run(task("repair", { kind: "repair" }), chats, q);
    await run(task("again on iQOO"), chats, q);
    expect(seen.map((o) => o.resume)).toEqual([undefined, undefined, undefined, "s1"]);
  });

  it("starts fresh after the chat window, past the context limit, or when chats are off", () => {
    let t = 0;
    const chats = new Chats(null, 60 * 60_000, () => t);
    chats.record(task("a"), "s1", 1000);
    t = 61 * 60_000;
    expect(chats.continued(task("b"))).toEqual({ why: "last task 61 min ago" });
    chats.record(task("a"), "s2", CHAT_CONTEXT_LIMIT + 1);
    expect(chats.continued(task("b")).link).toBeUndefined();
    const off = new Chats(null, 0, () => 0);
    off.record(task("a"), "s1", 10);
    expect(off.continued(task("b"))).toEqual({ why: "chats are off" });
  });

  it("a session that cannot be resumed costs nothing: the task runs in a fresh chat", async () => {
    const chats = new Chats(null, 60 * 60_000, () => 1);
    chats.record(task("a"), "gone", 100, 0, RULES);
    const { q, seen } = fakeSdk((o) => (o.resume ? [result("error_during_execution", "", ["No conversation found with session ID: gone"])] : ok()));
    const out = await run(task("next"), chats, q);
    expect(seen.map((o) => o.resume)).toEqual(["gone", undefined]);
    expect(out.outcome).toBe("succeeded");
    expect(chats.continued(task("x")).link?.sessionId).toBe("s1");
  });

  it("a fresh chat after a failed resume does not inherit the old session's cost", async () => {
    const chats = new Chats(null, 60 * 60_000, () => 1);
    chats.record(task("a"), "gone", 100, 0.4, RULES);
    const resumeFailed = { type: "result", subtype: "error_during_execution", result: "", is_error: true, num_turns: 1,
      errors: ["No conversation found"], total_cost_usd: 0.7 } as unknown as SDKMessage;
    // The fresh session starts (init) and answers, but ends without a result message: no cost of its own.
    const { q, seen } = fakeSdk((o) => (o.resume ? [resumeFailed] : [init("?"), assistant("Working.")]));
    await run(task("next"), chats, q);
    expect(seen.map((o) => o.resume)).toEqual(["gone", undefined]);
    const link = chats.continued(task("x")).link;
    expect(link?.sessionId).toBe("s1");
    expect(link?.costUsd).toBe(0);
  });

  it("a resume that throws before any answer also falls back to a fresh chat", async () => {
    const chats = new Chats(null, 60 * 60_000, () => 1);
    chats.record(task("a"), "bad", 100, 0, RULES);
    const { q, seen } = fakeSdk((o) => (o.resume ? new Error("Claude Code process exited with code 1") : ok()));
    expect((await run(task("next"), chats, q)).outcome).toBe("succeeded");
    expect(seen).toHaveLength(2);
  });

  it("a resumed task that fails after the model answered is not retried", async () => {
    const chats = new Chats(null, 60 * 60_000, () => 1);
    chats.record(task("a"), "s9", 100, 0, RULES);
    const { q, seen } = fakeSdk(() => [init("?"), assistant("Trying."), result("error_during_execution", "", ["boom"])]);
    expect((await run(task("next"), chats, q)).outcome).toBe("failed");
    expect(seen).toHaveLength(1);
  });

  it("the prompt tells the AI how to read the chat so far", async () => {
    const { q, seen } = fakeSdk(ok);
    await run(task("x"), new Chats(null, 1, () => 1), q);
    const p = promptText(seen[0]!.systemPrompt as string[]);
    expect(p).toContain("The task is the user's newest message");
    expect(p).toContain("look at the screen before acting on it, and call finish once for the newest task");
  });

  it("the link survives a runner restart, and a broken file means fresh chats", () => {
    const dir = mkdtempSync(join(tmpdir(), "chats-"));
    const file = join(dir, "sub", "chats.json");
    new Chats(file, 60_000, () => 5).record(task("a"), "s1", 42);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ ph_01: { sessionId: "s1", endedAt: 5, tasks: 1, contextTokens: 42, costUsd: 0 } });
    expect(new Chats(file, 60_000, () => 6).continued(task("b")).link?.sessionId).toBe("s1");
    writeFileSync(file, "{not json");
    expect(new Chats(file, 60_000, () => 6).continued(task("b")).link).toBeUndefined();
  });

  it("chat key and window settings", () => {
    expect(chatKey(task("a"))).toBe("ph_01");
    expect(chatKey({ rigId: "rig_01", platform: "ios" })).toBe("rig_01:ios");
    expect(chatWindowMs({})).toBe(DEFAULT_CHAT_MINUTES * 60_000);
    expect(chatWindowMs({ AGENT_CHAT_MINUTES: "0" })).toBe(0);
    expect(chatWindowMs({ AGENT_CHAT_MINUTES: "180" })).toBe(180 * 60_000);
    expect(chatWindowMs({ AGENT_CHAT_MINUTES: "soon" })).toBe(DEFAULT_CHAT_MINUTES * 60_000);
  });
});
