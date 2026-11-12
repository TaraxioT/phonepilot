// One Agent SDK session for one run. Emits RunEvents; always ends with exactly one `done`.
import { createSdkMcpServer, type Options, query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { HubClient, RunEvent, StartAgentRun } from "@esp-auto/contracts";

export const MODEL = "claude-opus-5-5";
export const WORKSPACE = "/home/node/workspace";
export const MAX_TURNS = 60;

export type Outcome = "succeeded" | "failed" | "cancelled";
export type QueryFn = (params: { prompt: string; options?: Options }) => AsyncIterable<SDKMessage>;

export interface RunDeps {
  hub: HubClient;
  events: (ev: RunEvent) => Promise<void>;
  signal: AbortSignal;
  queryImpl?: QueryFn;
}

export async function runAgent(input: StartAgentRun, deps: RunDeps): Promise<{ outcome: Outcome; summary: string }> {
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
  try {
    await emit({ type: "status", status: "running" });
    const phone = createSdkMcpServer({ name: "phone", tools: [] });
    const options: Options = {
      model: MODEL,
      tools: [],
      mcpServers: { phone },
      allowedTools: ["mcp__phone__*"],
      skills: "all",
      permissionMode: "dontAsk",
      cwd: WORKSPACE,
      settingSources: ["project"],
      maxTurns: MAX_TURNS,
      abortController,
    };
    for await (const m of (deps.queryImpl ?? query)({ prompt: input.prompt, options })) {
      if (m.type === "assistant" && m.parent_tool_use_id === null) {
        const text = m.message.content.flatMap((b) => (b.type === "text" && b.text.trim() ? [b.text] : [])).join("\n");
        if (text) await emit({ type: "agent_text", text });
      } else if (m.type === "result") {
        if (m.subtype === "success") {
          outcome = "succeeded";
          summary = m.result;
        } else {
          outcome = "failed";
          summary = [m.subtype, ...m.errors].join(": ");
        }
      }
    }
    if (deps.signal.aborted) [outcome, summary] = ["cancelled", "cancelled by the user"];
  } catch (e) {
    if (deps.signal.aborted) [outcome, summary] = ["cancelled", "cancelled by the user"];
    else [outcome, summary] = ["failed", e instanceof Error ? e.message : String(e)];
  } finally {
    deps.signal.removeEventListener("abort", onAbort);
  }
  await emit({ type: "done", outcome, summary });
  return { outcome, summary };
}
