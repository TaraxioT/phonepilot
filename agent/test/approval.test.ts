import type { HookInput, SyncHookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import type { ApprovalState, CreateApprovalRequest, RunEvent, StartAgentRun } from "@phonepilot/contracts";
import { box, makeFrame } from "@phonepilot/core/testing";
import { describe, expect, it } from "vitest";
import { makeApprovalHook, makeRequestApprovalTool } from "../src/hooks/approval.js";
import type { CallToolResult } from "../src/tools/result.js";
import { RunState } from "../src/tools/state.js";

const input: StartAgentRun = { runId: "run_01", rigId: "rig_01", kind: "agent", prompt: "Text Mom", platform: "ios" };

function stateWith(ocr = [box("Send", 0.45, 0.88, 0.1, 0.04), box("Cancel", 0.05, 0.05, 0.15, 0.04)]) {
  const state = new RunState();
  state.shown(makeFrame({ w: 512, h: 1024, ocr })); // a 512×1024 view
  return state;
}

async function gate(state: RunState, tool: string, toolInput: Record<string, unknown>) {
  const hook = makeApprovalHook(state);
  const hookInput = { hook_event_name: "PreToolUse", tool_name: `mcp__phone__${tool}`, tool_input: toolInput, tool_use_id: "tu_1",
    session_id: "s", transcript_path: "/t", cwd: "/w" } as HookInput;
  return (await hook(hookInput, "tu_1", { signal: new AbortController().signal })) as SyncHookJSONOutput;
}

const denied = (out: SyncHookJSONOutput) => out.hookSpecificOutput?.hookEventName === "PreToolUse" && out.hookSpecificOutput.permissionDecision === "deny";
const reason = (out: SyncHookJSONOutput) => (out.hookSpecificOutput as { permissionDecisionReason?: string } | undefined)?.permissionDecisionReason ?? "";

function approvalApi(decisions: ApprovalState[]) {
  const created: CreateApprovalRequest[] = [];
  const waits: number[] = [];
  return {
    created, waits,
    api: {
      createApproval: async (req: CreateApprovalRequest) => (created.push(req), { approvalId: "ap_1" }),
      waitApproval: async (_id: string, waitMs: number) => (waits.push(waitMs), { status: decisions.shift() ?? "pending" }),
    },
  };
}

async function request(state: RunState, decisions: ApprovalState[], signal = new AbortController().signal) {
  const events: RunEvent[] = [];
  const a = approvalApi(decisions);
  const t = makeRequestApprovalTool({ input, state, api: a.api, events: async (ev) => void events.push(ev), signal });
  const result = (await t.handler({ summary: "Send 'hello' to Mom" }, {})) as CallToolResult;
  const text = result.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");
  return { result, text, events, ...a };
}

describe("approval gate on a layout read from the tree (no image)", () => {
  it("tap_text and px taps are checked against the tree's labels in px of the view (1000×2000 screen → 512×1024)", async () => {
    const state = new RunState();
    const n = (id: string, label: { text?: string; desc?: string }, x: number, y: number) =>
      ({ id, ...label, cls: "android.widget.TextView", clickable: true, editable: false, x, y, w: 0.1, h: 0.04 });
    state.observed({ ts: 1, w: 1000, h: 2000, settled: true, a11y: [n("1", { text: "Hi Mom" }, 0.7, 0.9), n("2", { desc: "Send" }, 0.76, 0.9),
      n("3", { text: "Cancel" }, 0.05, 0.05)] });
    expect(denied(await gate(state, "tap_text", { text: "Hi Mom" }))).toBe(true);
    expect(denied(await gate(state, "tap", { x: 415, y: 942 }))).toBe(true);
    expect(denied(await gate(state, "tap", { x: 51, y: 72 }))).toBe(false);
  });
});

describe("approval gate on a screen hidden from screen sharing", () => {
  const n = (id: string, label: { text?: string; desc?: string }, x: number, y: number) =>
    ({ id, ...label, cls: "android.widget.TextView", clickable: true, editable: false, x, y, w: 0.1, h: 0.04 });

  it("tap_text finds its target in the layout, so a label next to Send is gated", async () => {
    const state = new RunState();
    state.shown({ ...makeFrame({ w: 461, h: 1024, ocr: [] }), hidden: true,
      a11y: [n("1", { text: "Hi Mom" }, 0.7, 0.9), n("2", { desc: "Send" }, 0.76, 0.9)] });
    expect(denied(await gate(state, "tap_text", { text: "Hi Mom" }))).toBe(true);
  });

  it("tap_text's occurrence counts the way performAction does: a layout duplicate of an OCR match is not a second match", async () => {
    const state = new RunState();
    state.shown({ ...makeFrame({ w: 1000, h: 2000, ocr: [box("Reply", 0.1, 0.1, 0.1, 0.04), box("Reply", 0.38, 0.88, 0.1, 0.04),
      box("Send", 0.45, 0.88, 0.1, 0.04)] }), a11y: [n("1", { text: "Reply" }, 0.1, 0.1)] });
    // The second on-screen "Reply" is next to Send; the layout's copy of the first must not take its place.
    expect(denied(await gate(state, "tap_text", { text: "Reply", occurrence: 2 }))).toBe(true);
    state.approvedToken = null;
    expect(denied(await gate(state, "tap_text", { text: "Reply", occurrence: 1 }))).toBe(false);
  });

  it("a tap on the layout's Send button needs approval even though the black image has no OCR", async () => {
    const state = new RunState();
    state.shown({ ...makeFrame({ w: 461, h: 1024, ocr: [] }), hidden: true, fg: "com.whatsapp",
      a11y: [{ id: "5", desc: "Send", cls: "android.widget.ImageButton", clickable: true, editable: false, x: 0.86, y: 0.9, w: 0.1, h: 0.05 }] });
    const out = await gate(state, "tap", { x: 420, y: 947 });
    expect(denied(out)).toBe(true);
    expect(reason(out)).toContain('"send"');
  });
});

describe("approval gate", () => {
  it("tap on 'Send' without approval is denied with approval_required", async () => {
    const out = await gate(stateWith(), "tap", { x: 250, y: 900 });
    expect(denied(out)).toBe(true);
    expect(reason(out)).toBe('approval_required: "send" near target. Call request_approval with a one-line summary first.');
  });

  it("tap far from keywords is allowed", async () => {
    const out = await gate(stateWith(), "tap", { x: 250, y: 500 });
    expect(denied(out)).toBe(false);
  });

  it("tap_text on a keyword and long_press near one are gated; swipe and screen are not", async () => {
    const state = stateWith();
    expect(denied(await gate(state, "tap_text", { text: "Send" }))).toBe(true);
    expect(denied(await gate(state, "long_press", { x: 250, y: 900 }))).toBe(true);
    expect(denied(await gate(state, "swipe", { x1: 250, y1: 900, x2: 250, y2: 50 }))).toBe(false);
    expect(denied(await gate(state, "screen", {}))).toBe(false);
  });

  it("tap_text resolves the label's position: a harmless label next to 'Delete' is gated", async () => {
    const state = stateWith([box("Edit", 0.40, 0.5, 0.06, 0.04), box("Delete", 0.47, 0.5, 0.06, 0.04)]);
    expect(denied(await gate(state, "tap_text", { text: "Edit" }))).toBe(true);
  });

  it("before any screen the gate stays out of the way (the tool itself errors)", async () => {
    expect(denied(await gate(new RunState(), "tap", { x: 1, y: 1 }))).toBe(false);
  });

  it("after approved request_approval the next tap passes and the one after is gated again", async () => {
    const state = stateWith();
    const r = await request(state, ["pending", "approved"]);
    expect(r.result.isError).toBeFalsy();
    expect(r.text).toMatch(/^approved/);
    expect(r.created[0]).toEqual({ runId: "run_01", rigId: "rig_01", summary: "Send 'hello' to Mom", frameKey: state.lastFrame!.frameKey });
    expect(r.waits).toEqual([25000, 25000]);
    expect(denied(await gate(state, "tap", { x: 250, y: 900 }))).toBe(false);
    expect(denied(await gate(state, "tap", { x: 250, y: 900 }))).toBe(true);
  });

  it("denied approval → tool returns approval_denied and the run status returns to running", async () => {
    const state = stateWith();
    const r = await request(state, ["denied"]);
    expect(r.result.isError).toBe(true);
    expect(r.text).toMatch(/^approval_denied/);
    expect(r.events).toEqual([{ type: "status", status: "waiting_approval" }, { type: "status", status: "running" }]);
    expect(denied(await gate(state, "tap", { x: 250, y: 900 }))).toBe(true);
  });

  it("expired approval counts as denied", async () => {
    const r = await request(stateWith(), ["expired"]);
    expect(r.result.isError).toBe(true);
    expect(r.text).toMatch(/^approval_denied: .*expired/);
  });

  it("a cancelled run stops waiting", async () => {
    const ctl = new AbortController();
    ctl.abort();
    const r = await request(stateWith(), ["pending", "pending", "approved"], ctl.signal);
    expect(r.result.isError).toBe(true);
    expect(r.waits.length).toBeLessThanOrEqual(1);
  });

  it("a cancel during a long-poll ends it at once: the run's signal reaches the poll", async () => {
    const ctl = new AbortController();
    const state = stateWith();
    const signals: (AbortSignal | undefined)[] = [];
    const t = makeRequestApprovalTool({
      input, state, events: async () => {}, signal: ctl.signal,
      api: {
        createApproval: async () => ({ approvalId: "ap_1" }),
        // A Worker long-poll that only ends when its signal fires (a real one waits 25 s).
        waitApproval: (_id, _ms, signal) => new Promise((_, reject) => {
          signals.push(signal);
          signal?.addEventListener("abort", () => reject(new Error("internal: GET /internal/approvals/ap_1 was cancelled")));
        }),
      },
    });
    const pending = t.handler({ summary: "Send 'hello' to Mom" }, {}) as Promise<CallToolResult>;
    await new Promise((r) => setTimeout(r, 5));
    ctl.abort();
    const result = await pending;
    expect(signals).toEqual([ctl.signal]);
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: "text", text: "approval_denied: the run was cancelled" }]);
    expect(state.approvedToken).toBeNull();
  });
});

describe("approval gate on steps", () => {
  it("a steps call with a gated step near a keyword is denied, naming the step; approval does not let it through", async () => {
    const state = stateWith();
    const steps = [{ op: "open_app", name: "Messages" }, { op: "tap_text", text: "Mom" }, { op: "type", text: "hi" }, { op: "tap_text", text: "Send" }];
    const out = await gate(state, "steps", { steps });
    expect(denied(out)).toBe(true);
    expect(reason(out)).toMatch(/^approval_required: step 4 \(tap_text\) is near "send"/);
    state.approvedToken = "ap_1";
    expect(denied(await gate(state, "steps", { steps }))).toBe(true);
    expect(state.approvedToken).toBe("ap_1"); // kept for the single tap that follows
    expect(denied(await gate(state, "steps", { steps: [{ op: "tap", x: 250, y: 900 }] }))).toBe(true);
  });

  it("steps without keywords pass; a gated step in them uses up an approval, other ops do not", async () => {
    const state = stateWith();
    state.approvedToken = "ap_1";
    expect(denied(await gate(state, "steps", { steps: [{ op: "type", text: "hello" }, { op: "expect", text: "hello" }] }))).toBe(false);
    expect(state.approvedToken).toBe("ap_1");
    expect(denied(await gate(state, "steps", { steps: [{ op: "tap_text", text: "Cancel" }, { op: "tap", x: 250, y: 500 }] }))).toBe(false);
    expect(state.approvedToken).toBeNull();
  });
});
