// Spec D8: human approval before irreversible taps.
// A PreToolUse hook denies tap / tap_text / long_press whose target is near an approval keyword in the last frame's
// OCR or layout, unless request_approval was approved since the last gated action (one approval = one action).
import { type HookCallback, type SdkMcpToolDefinition, tool } from "@anthropic-ai/claude-agent-sdk";
import { APPROVAL_TTL_MS } from "@esp-auto/contracts";
import type { ApprovalStatusResponse, CreateApprovalRequest, CreateApprovalResponse, RunEvent, StartAgentRun } from "@esp-auto/contracts";
import { approvalGate, findOnFrame, pxToNorm } from "@esp-auto/core";
import { nodeBoxes } from "../tools/layout.js";
import { z } from "zod";
import { fail, ok, textBlock } from "../tools/result.js";
import type { RunState } from "../tools/state.js";

export const GATED_TOOLS = new Set(["mcp__phone__tap", "mcp__phone__tap_text", "mcp__phone__long_press"]);
/** Long-poll slice for GET /internal/approvals/:id. */
export const APPROVAL_POLL_MS = 25_000;

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** What the gate needs to know about a pointer tool call: where it lands and, for tap_text, the label. */
function targetOf(state: RunState, toolName: string, toolInput: Record<string, unknown>): { target: { x: number; y: number } | null; text?: string } {
  if (toolName === "mcp__phone__tap_text") {
    const text = typeof toolInput.text === "string" ? toolInput.text : "";
    const occurrence = num(toolInput.occurrence) ?? 1;
    // The same lookup performAction's tap_text uses, so the gate checks the spot that will actually be tapped.
    const m = state.observation ? findOnFrame(state.observation, text, { occurrence }) : null;
    return { target: m ? { x: m.cx, y: m.cy } : null, text };
  }
  const x = num(toolInput.x);
  const y = num(toolInput.y);
  const space = state.space;
  return { target: x !== null && y !== null && space ? pxToNorm({ x, y }, space) : null };
}

/** What the gate reads near a target: OCR plus the layout's labels (a layout or an app hidden from screen sharing has no OCR at all). */
function gateBoxes(state: RunState) {
  return [...(state.observation?.ocr ?? []), ...nodeBoxes(state.observation?.a11y)];
}

export function makeApprovalHook(state: RunState): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse" || !GATED_TOOLS.has(input.tool_name)) return {};
    // No look at the screen yet: the tool itself refuses ("call screen first").
    if (!state.observation) return {};
    const toolInput = (input.tool_input ?? {}) as Record<string, unknown>;
    const { target, text } = targetOf(state, input.tool_name, toolInput);
    const gate = approvalGate({ target, ocr: gateBoxes(state), ...(text !== undefined ? { text } : {}) });
    // An approval covers exactly the next gated action, whether or not that action needed it.
    const approved = state.approvedToken !== null;
    state.approvedToken = null;
    if (!gate.required || approved) return {};
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `approval_required: "${gate.keyword}" near target. Call request_approval with a one-line summary first.`,
      },
    };
  };
}

export interface ApprovalToolContext {
  input: StartAgentRun;
  state: RunState;
  api: {
    createApproval(req: CreateApprovalRequest): Promise<CreateApprovalResponse>;
    waitApproval(approvalId: string, waitMs: number): Promise<ApprovalStatusResponse>;
  };
  events: (ev: RunEvent) => Promise<void>;
  signal: AbortSignal;
}

export function makeRequestApprovalTool(ctx: ApprovalToolContext): SdkMcpToolDefinition<any> {
  return tool("request_approval",
    "Ask the user to approve the next irreversible action (send, pay, delete, post, confirm…). Blocks until they decide (up to 10 minutes). If approved, exactly one following tap / tap_text / long_press is allowed.",
    { summary: z.string().min(1).max(300).describe("one line: what will happen, e.g. \"Send 'hello' to Mom in Messages\"") },
    async ({ summary }) => {
      const { state, input } = ctx;
      state.approvedToken = null;
      await ctx.events({ type: "status", status: "waiting_approval" });
      let status: ApprovalStatusResponse["status"] = "pending";
      let approvalId: string | undefined;
      try {
        ({ approvalId } = await ctx.api.createApproval({ runId: input.runId, rigId: input.rigId, summary, frameKey: state.lastFrame?.frameKey ?? null }));
        // Bounded even if the Worker never expires it; each poll counts as progress for the run watchdog.
        const giveUpAt = Date.now() + APPROVAL_TTL_MS + 60_000;
        while (status === "pending" && !ctx.signal.aborted && Date.now() < giveUpAt) {
          ({ status } = await ctx.api.waitApproval(approvalId, APPROVAL_POLL_MS));
          state.touch();
        }
        if (status === "pending") status = "expired";
      } catch (e) {
        await ctx.events({ type: "status", status: "running" });
        return fail(`approval_denied: the approval could not be requested (${e instanceof Error ? e.message : String(e)})`);
      }
      await ctx.events({ type: "status", status: "running" });
      if (ctx.signal.aborted) return fail("approval_denied: the run was cancelled");
      if (status === "approved") {
        state.approvedToken = approvalId!;
        return ok(textBlock("approved: the next tap, tap_text or long_press may proceed. Do it now; a later one needs a new approval."));
      }
      return fail(status === "expired"
        ? "approval_denied: the request expired after 10 minutes without an answer. Do not do the action; finish failed or ask again."
        : "approval_denied: the user denied it. Do not do the action.");
    });
}
