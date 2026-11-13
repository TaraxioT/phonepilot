// The in-process MCP server "phone". Claude sees each tool as mcp__phone__<name>.
// Pointer tools take PIXEL coordinates of the most recent image Claude was shown and convert with pxToNorm.
import { createSdkMcpServer, type McpSdkServerConfigWithInstance, type SdkMcpToolDefinition, tool } from "@anthropic-ai/claude-agent-sdk";
import {
  Action, type ActionInput, APPROVAL_TTL_MS, type Frame, type HubClient, hubErrorCode, KeyName, Mod, type PointerMode, RecipeDraft, type SaveRecipeRequest,
  type SaveRecipeResponse, type StartAgentRun, SystemAction,
} from "@esp-auto/contracts";
import { type ActionResult, performAction, pxToNorm } from "@esp-auto/core";
import { z } from "zod";
import { type CallToolResult, fail, imageBlock, ok, textBlock } from "./result.js";
import { blankNotice, LAYOUT_BUDGET_AFTER_ACTION, LAYOUT_BUDGET_SCREEN, layoutLines } from "./layout.js";
import { type Attempt, attemptHub, offlineCode, type Reconnected, withReconnect } from "./reconnect.js";
import type { RunState } from "./state.js";

/** Longest side of the screenshot returned after each action (keeps image tokens down). */
export const AFTER_ACTION_MAX_SIDE = 768;
/** Longest side of the screenshot the screen tool returns. */
export const SCREEN_MAX_SIDE = 1024;
const MAX_OCR_LINES = 200;
/** No tool call may hang a run. Longest legitimate ones: about 75 s riding out a reconnect, 60 s wait_for. */
export const TOOL_DEADLINE_MS = 120_000;
/** request_approval waits for a person: the approval TTL plus slack. */
export const APPROVAL_DEADLINE_MS = APPROVAL_TTL_MS + 120_000;

export interface ToolContext {
  input: StartAgentRun;
  hub: HubClient;
  api: { saveRecipe(req: SaveRecipeRequest): Promise<SaveRecipeResponse> };
  state: RunState;
  pointerMode: PointerMode;
  sleep?: (ms: number) => Promise<void>;
  /** User-visible progress line (the runner posts it as agent_text), e.g. while the phone reconnects. */
  notify?: (text: string) => Promise<void>;
  /** Tools added by later tasks (request_approval). */
  extraTools?: SdkMcpToolDefinition<any>[];
  /** Overrides TOOL_DEADLINE_MS / APPROVAL_DEADLINE_MS (tests). */
  deadlineMs?: (toolName: string) => number;
}

const deadlineFor = (name: string) => (name === "request_approval" ? APPROVAL_DEADLINE_MS : TOOL_DEADLINE_MS);

/**
 * Every tool call ends: after its deadline the model gets a timeout error and the run goes on (the stuck call is left to
 * the HTTP timeouts). Start and end count as progress for the run watchdog.
 */
export function withDeadline(t: SdkMcpToolDefinition<any>, state: RunState, ms: number): SdkMcpToolDefinition<any> {
  return {
    ...t,
    handler: async (args, extra) => {
      state.touch();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<CallToolResult>((resolve) => {
        timer = setTimeout(() => resolve(fail(`timeout: ${t.name} did not finish within ${ms / 1000} s. Look at the screen and decide again; `
          + "if this keeps happening, finish failed and say the phone stopped responding.")), ms);
      });
      try {
        return await Promise.race([t.handler(args, extra), timeout]);
      } finally {
        clearTimeout(timer);
        state.touch();
      }
    },
  };
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Text that goes with each screenshot: a blank-image notice, the foreground app, OCR boxes and the layout list. */
export function describeFrame(frame: Frame, layoutBudget = LAYOUT_BUDGET_SCREEN): string {
  const px = (v: number, size: number) => Math.round(v * size);
  const lines = frame.ocr.slice(0, MAX_OCR_LINES).map((b) =>
    `${JSON.stringify(b.text)} x=${px(b.x, frame.w)} y=${px(b.y, frame.h)} w=${px(b.w, frame.w)} h=${px(b.h, frame.h)}`);
  const more = frame.ocr.length > MAX_OCR_LINES ? `\n… ${frame.ocr.length - MAX_OCR_LINES} more boxes` : "";
  const ocr = lines.length ? `OCR boxes (pixels, top-left x/y):\n${lines.join("\n")}${more}` : "OCR: no text found.";
  const parts = [
    blankNotice(frame),
    frame.fg ? `Foreground app: ${frame.fg}` : null,
    `Screen ${frame.w}×${frame.h} px. Pixel coordinates for tap, long_press and swipe now refer to this image.`,
    ocr,
  ];
  if (frame.a11y) {
    const { lines, shown, total } = layoutLines(frame.a11y, frame, layoutBudget);
    parts.push(lines.length
      ? `Layout (accessibility tree; exact text; centre as normalised x,y = image px):\n${lines.join("\n")}${shown < total ? `\n… ${total - shown} more nodes not shown` : ""}`
      : "Layout: no labelled nodes.");
  }
  return parts.filter((p): p is string => p !== null).join("\n");
}

const errorText = (e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  const code = hubErrorCode(e);
  return code && !msg.startsWith(code) ? `${code}: ${msg}` : msg;
};

export function buildPhoneTools(ctx: ToolContext): SdkMcpToolDefinition<any>[] {
  const { hub, state, input } = ctx;
  const sleep = ctx.sleep ?? realSleep;
  const runId = input.runId;
  const rc = { sleep, ...(ctx.notify ? { notify: ctx.notify } : {}) };
  const notes = (...n: (string | null)[]) => n.filter((x): x is string => x !== null).map((x) => textBlock(x));

  /** Retries ran out: remember it for the run's summary and tell the model to stop. */
  function giveUp(r: Extract<Reconnected<unknown>, { ok: false }>): CallToolResult {
    state.offline = { code: r.code, summary: r.message };
    const what = r.code === "phone_offline" ? "phone" : "bridge";
    return fail(`${r.message}\nThe run cannot continue: call finish with outcome "failed" and say the ${what} is offline.`);
  }

  async function show(maxSide: number): Promise<Frame> {
    const frame = await hub.getFrame({ ocr: true, a11y: true, maxSide, runId });
    state.shown(frame);
    return frame;
  }

  /** Pixel point in the last image → normalized, or an error message. */
  function norm(x: number, y: number): { x: number; y: number } | string {
    const img = state.image;
    if (!img) return "call screen first: pointer tools need a screenshot to measure coordinates against";
    if (x < 0 || y < 0 || x > img.w || y > img.h) return `point (${x}, ${y}) is outside the last screen (${img.w}×${img.h} px)`;
    return pxToNorm({ x, y }, img);
  }

  async function act(action: ActionInput): Promise<CallToolResult> {
    let sent: Reconnected<ActionResult>;
    try {
      // An offline phone or bridge means the action did not get through; it is sent again once they are back.
      sent = await withReconnect(rc, async (): Promise<Attempt<ActionResult>> => {
        const r = await performAction(Action.parse(action), {
          hub, platform: input.platform, pointerMode: ctx.pointerMode, runId, sleep, ...(state.lastFrame ? { lastFrame: state.lastFrame } : {}),
        });
        const code = r.ok ? null : offlineCode(r.error);
        return code && !r.ok ? { offline: code, detail: r.detail } : { value: r };
      });
    } catch (e) {
      return fail(`bridge_error: ${errorText(e)}`);
    }
    if (!sent.ok) return giveUp(sent);
    state.offline = undefined;
    const res = sent.value;
    if (!res.ok) {
      if (res.frame) {
        state.shown(res.frame);
        return fail(`${res.error}: ${res.detail}`, imageBlock(res.frame), textBlock(describeFrame(res.frame, LAYOUT_BUDGET_AFTER_ACTION)));
      }
      return fail(`${res.error}: ${res.detail}`);
    }
    try {
      const after = await withReconnect(rc, () => attemptHub(() => show(AFTER_ACTION_MAX_SIDE)));
      if (!after.ok) return giveUp(after);
      return ok(...notes(sent.note, after.note), textBlock(`${action.op} done.`), imageBlock(after.value), textBlock(describeFrame(after.value, LAYOUT_BUDGET_AFTER_ACTION)));
    } catch (e) {
      return fail(`${action.op} was sent, but the screen could not be read: ${errorText(e)}`);
    }
  }

  const px = z.number().min(0).describe("pixels in the last screenshot");

  const tools: SdkMcpToolDefinition<any>[] = [
    tool("screen", "Take a fresh screenshot of the phone. Returns the image and the on-screen text (OCR) with pixel boxes. Call this before any pointer action and whenever you are unsure what is on screen.",
      { ocr: z.boolean().optional().describe("include OCR text boxes (default true)") },
      async ({ ocr }) => {
        try {
          const r = await withReconnect(rc, () => attemptHub(() => hub.getFrame({ ocr: ocr ?? true, a11y: true, maxSide: SCREEN_MAX_SIDE, runId })));
          if (!r.ok) return giveUp(r);
          state.offline = undefined;
          state.shown(r.value);
          return ok(...notes(r.note), imageBlock(r.value), textBlock(describeFrame(r.value)));
        } catch (e) {
          return fail(errorText(e));
        }
      }, { annotations: { readOnlyHint: true } }),

    tool("tap", "Tap a point given in pixels of the last screenshot.", { x: px, y: px }, async ({ x, y }) => {
      const p = norm(x, y);
      return typeof p === "string" ? fail(p) : act({ op: "tap", ...p });
    }),

    tool("tap_text", "Find on-screen text (OCR, case-insensitive) and tap its center. Prefer this over raw tap.",
      { text: z.string().min(1), occurrence: z.number().int().min(1).optional().describe("1 = topmost match") },
      async ({ text, occurrence }) => {
        if (!state.image) return fail(norm(0, 0) as string);
        return act({ op: "tap_text", text, ...(occurrence ? { occurrence } : {}) });
      }),

    tool("long_press", "Press and hold a point given in pixels of the last screenshot.",
      { x: px, y: px, holdMs: z.number().int().min(300).max(5000).optional() },
      async ({ x, y, holdMs }) => {
        const p = norm(x, y);
        return typeof p === "string" ? fail(p) : act({ op: "long_press", ...p, ...(holdMs ? { holdMs } : {}) });
      }),

    tool("swipe", "Drag from (x1,y1) to (x2,y2), pixels of the last screenshot. Swipe up (y2 < y1) to scroll down.",
      { x1: px, y1: px, x2: px, y2: px, durationMs: z.number().int().min(50).max(3000).optional() },
      async ({ x1, y1, x2, y2, durationMs }) => {
        const a = norm(x1, y1);
        const b = norm(x2, y2);
        if (typeof a === "string") return fail(a);
        if (typeof b === "string") return fail(b);
        return act({ op: "swipe", x1: a.x, y1: a.y, x2: b.x, y2: b.y, ...(durationMs ? { durationMs } : {}) });
      }),

    tool("type_text", "Type text into the focused field with the keyboard.", { text: z.string().min(1).max(4000) },
      async ({ text }) => act({ op: "type", text })),

    tool("press_key", "Press one key, optionally with modifiers (e.g. key ENTER; key 'a' with mods [GUI]).",
      { key: KeyName, mods: z.array(Mod).max(4).optional() },
      async ({ key, mods }) => act({ op: "key", key, ...(mods ? { mods } : {}) })),

    tool("system", "System navigation: home, back (Android only), app_switcher, search (iOS only, opens Spotlight), keyboard_toggle (iOS only), volume_up, volume_down. An action the platform lacks fails with unsupported_on_platform.",
      { action: SystemAction }, async ({ action }) => act({ op: "system", action })),

    tool("run_shortcut", "iOS only: run a Shortcut by name through Spotlight. Fastest way to do anything a Shortcut covers.",
      { name: z.string().min(1) }, async ({ name }) => act({ op: "run_shortcut", name })),

    tool("open_app", "Open an app by name: Spotlight on iOS; on Android, home, then the app drawer's search (swipe up, tap \"Search apps\", type, tap the result).",
      { name: z.string().min(1) }, async ({ name }) => act({ op: "open_app", name })),

    tool("wait_for", "Wait until text appears on screen (or disappears with absent: true).",
      { text: z.string().min(1), timeoutMs: z.number().int().min(0).max(60000).optional(), absent: z.boolean().optional() },
      async ({ text, timeoutMs, absent }) => act({ op: "expect", text, ...(timeoutMs !== undefined ? { timeoutMs } : {}), ...(absent ? { absent } : {}) })),

    tool("save_recipe", "Save the task as a replayable recipe draft. Steps use the action format with NORMALIZED coordinates (0..1); prefer tap_text and add expect checkpoints. Use {{param}} in text for parameters.",
      {
        name: z.string().min(1).max(80),
        // Straight from the contract, so new param fields (e.g. secret) are not stripped by input validation.
        params: RecipeDraft.shape.params.unwrap().optional().describe("name → { description?, secret? }; secret values are masked in repair prompts"),
        steps: z.array(Action).describe("1..200 steps"),
      },
      async ({ name, params, steps }) => {
        const draft = RecipeDraft.safeParse({ name, platform: input.platform, params: params ?? {}, steps });
        if (!draft.success) return fail(`invalid recipe: ${draft.error.message}`);
        try {
          const repairOf = input.kind === "repair" ? input.repair?.recipeId : undefined;
          const saved = await ctx.api.saveRecipe({ runId, draft: draft.data, ...(repairOf ? { recipeId: repairOf } : {}) });
          return ok(textBlock(`Saved recipe ${saved.recipeId} version ${saved.version} as a draft. The user promotes it.`));
        } catch (e) {
          return fail(`save failed: ${errorText(e)}`);
        }
      }),

    tool("finish", "End the run. Call exactly once, last, with the outcome and a short summary for the user.",
      { outcome: z.enum(["succeeded", "failed"]), summary: z.string().min(1).max(2000) },
      async ({ outcome, summary }) => {
        state.finish = { outcome, summary };
        return ok(textBlock("Recorded. Stop now."));
      }),

    ...(ctx.extraTools ?? []),
  ];
  return tools.map((t) => withDeadline(t, state, (ctx.deadlineMs ?? deadlineFor)(t.name)));
}

export function createPhoneServer(ctx: ToolContext): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({ name: "phone", tools: buildPhoneTools(ctx) });
}
