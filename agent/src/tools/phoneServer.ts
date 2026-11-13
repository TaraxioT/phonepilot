// The in-process MCP server "phone". Claude sees each tool as mcp__phone__<name>.
// Pointer tools take PIXEL coordinates of the most recent observation (the last image Claude was shown, or the screen
// size of the last layout read from the accessibility tree) and convert with pxToNorm.
// Tree-first: on phones that answer tree requests (Android with the accessibility service), an action returns the layout
// as text (a diff when little changed) and no image, unless the layout is thin.
import { createSdkMcpServer, type McpSdkServerConfigWithInstance, type SdkMcpToolDefinition, tool } from "@anthropic-ai/claude-agent-sdk";
import {
  Action, type ActionInput, APPROVAL_TTL_MS, type Frame, type HubClient, hubErrorCode, KeyName, Mod, type PointerMode, RecipeDraft, type SaveRecipeRequest,
  type SaveRecipeResponse, type StartAgentRun, SystemAction, type TreeSnapshot,
} from "@esp-auto/contracts";
import { type ActionResult, nodeLabel, performAction, pxToNorm, QUIET_MS, usefulNodes } from "@esp-auto/core";
import { z } from "zod";
import { type CallToolResult, type Content, fail, imageBlock, ok, textBlock } from "./result.js";
import { blankNotice, diffLayouts, diffText, LAYOUT_BUDGET_AFTER_ACTION, LAYOUT_BUDGET_SCREEN, layoutLines } from "./layout.js";
import { type Attempt, attemptHub, offlineCode, type Reconnected, withReconnect } from "./reconnect.js";
import type { LayoutSnapshot, RunState } from "./state.js";

/** Longest side of the screenshot returned after each action (keeps image tokens down). */
export const AFTER_ACTION_MAX_SIDE = 768;
/** Longest side of the screenshot the screen tool returns. */
export const SCREEN_MAX_SIDE = 1024;
const MAX_OCR_LINES = 200;
/** A layout with fewer labelled nodes than this says too little (a game, a video, a canvas): an image is attached. */
export const THIN_TREE_NODES = 4;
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
    `Screenshot ${frame.w}×${frame.h} px. Pixel coordinates for tap, long_press and swipe now refer to this ${frame.w}×${frame.h} image.`,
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

/** Labelled on-screen nodes: what decides whether a layout is thin. */
export const labelledCount = (tree: TreeSnapshot) => usefulNodes(tree.a11y).filter((n) => nodeLabel(n) !== "").length;

const PIXELS_HINT = "This is text from the accessibility tree, not a picture: it has no colours, images or unlabelled icons. Call screen when you need to see pixels.";

/**
 * Text for a layout read from the accessibility tree (no image): the foreground app, the pixel space, then the full
 * numbered list, or a diff against `prev` when little changed (see diffLayouts). `prev` undefined = always the full list.
 */
export function describeTree(tree: TreeSnapshot, opts: { prev?: LayoutSnapshot; budget?: number } = {}): string {
  const budget = opts.budget ?? LAYOUT_BUDGET_SCREEN;
  const parts: string[] = [];
  if (tree.fg) parts.push(`Foreground app: ${tree.fg}`);
  parts.push(`Screen ${tree.w}×${tree.h} px, read as a layout (no image). Pixel coordinates for tap, long_press and swipe now refer to this ${tree.w}×${tree.h} screen.`);
  if (!tree.settled) parts.push("The screen was still changing when this was read (animation, video or loading); look again if something seems missing.");
  const nodes = usefulNodes(tree.a11y);
  const d = opts.prev ? diffLayouts(opts.prev, { ...(tree.fg ? { fg: tree.fg } : {}), w: tree.w, h: tree.h, nodes }) : null;
  if (d?.kind === "diff") parts.push(diffText(d, tree, budget));
  else {
    const { lines, shown, total } = layoutLines(tree.a11y, tree, budget);
    parts.push(lines.length
      ? `Layout (accessibility tree; exact text; centre as normalised x,y = screen px):\n${lines.join("\n")}${shown < total ? `\n… ${total - shown} more nodes not shown` : ""}`
      : "Layout: no labelled nodes.");
  }
  parts.push(PIXELS_HINT);
  return parts.join("\n");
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
    const frame = await hub.getFrame({ ocr: true, a11y: true, maxSide, quietMs: QUIET_MS, runId });
    state.shown(frame);
    return frame;
  }

  /** The current tree, or null when the phone has none (remembered for the run). Offline errors propagate. */
  async function readTree(): Promise<TreeSnapshot | null> {
    if (!hub.getTree || state.support.tree === false) return null;
    try {
      const tree = await hub.getTree({ quietMs: QUIET_MS, runId });
      state.support.tree = true;
      return tree;
    } catch (e) {
      if (hubErrorCode(e) !== "unsupported_on_platform") throw e;
      state.support.tree = false;
      return null;
    }
  }

  /** Pixel point in the last observation → normalized, or an error message. */
  function norm(x: number, y: number): { x: number; y: number } | string {
    const sp = state.space;
    if (!sp) return "call screen first (or layout on Android): pointer tools need a look at the screen to measure coordinates against";
    const what = sp.source === "image" ? "image" : "screen (from the last layout)";
    if (x < 0 || y < 0 || x > sp.w || y > sp.h) return `point (${x}, ${y}) is outside the last ${what} (${sp.w}×${sp.h} px)`;
    return pxToNorm({ x, y }, sp);
  }

  /** Runs an action, riding out a brief disconnect. `failed` = no ActionResult (gave up offline, or an unexpected error). */
  async function perform(action: ActionInput): Promise<{ res: ActionResult; note: string | null } | { failed: CallToolResult }> {
    try {
      // An offline phone or bridge means the action did not get through; it is sent again once they are back.
      const sent = await withReconnect(rc, async (): Promise<Attempt<ActionResult>> => {
        const r = await performAction(Action.parse(action), {
          hub, platform: input.platform, pointerMode: ctx.pointerMode, runId, sleep, support: state.support,
          ...(state.lastFrame ? { lastFrame: state.lastFrame } : {}), ...(state.space ? { lastScreen: state.space } : {}),
        });
        const code = r.ok ? null : offlineCode(r.error);
        return code && !r.ok ? { offline: code, detail: r.detail } : { value: r };
      });
      if (!sent.ok) return { failed: giveUp(sent) };
      state.offline = undefined;
      return { res: sent.value, note: sent.note };
    } catch (e) {
      return { failed: fail(`bridge_error: ${errorText(e)}`) };
    }
  }

  /**
   * What the model sees after an action: the layout as text when the phone has a tree with enough labelled nodes (a
   * diff when little changed), else a small screenshot with OCR and layout. `reuse` is a tree the action already read.
   */
  async function lookAfter(reuse: TreeSnapshot | undefined): Promise<Reconnected<Content[]>> {
    let tree: TreeSnapshot | null = reuse ?? null;
    let note: string | null = null;
    if (!tree) {
      const r = await withReconnect(rc, () => attemptHub(readTree));
      if (!r.ok) return r;
      tree = r.value;
      note = r.note;
    }
    let why: string | null = null;
    if (tree) {
      const n = labelledCount(tree);
      if (n >= THIN_TREE_NODES) {
        const text = describeTree(tree, { budget: LAYOUT_BUDGET_AFTER_ACTION, ...(state.prevLayout ? { prev: state.prevLayout } : {}) });
        state.observed(tree);
        return { ok: true, value: [textBlock(text)], note };
      }
      why = `The layout has only ${n} labelled node${n === 1 ? "" : "s"}, so a screenshot is attached.`;
    }
    const after = await withReconnect(rc, () => attemptHub(() => show(AFTER_ACTION_MAX_SIDE)));
    if (!after.ok) return after;
    const blocks = [...(why ? [textBlock(why)] : []), imageBlock(after.value), textBlock(describeFrame(after.value, LAYOUT_BUDGET_AFTER_ACTION))];
    return { ok: true, value: blocks, note: note ?? after.note };
  }

  async function act(action: ActionInput): Promise<CallToolResult> {
    const sent = await perform(action);
    if ("failed" in sent) return sent.failed;
    const { res } = sent;
    if (!res.ok) {
      if (res.frame) {
        state.shown(res.frame);
        return fail(`${res.error}: ${res.detail}`, imageBlock(res.frame), textBlock(describeFrame(res.frame, LAYOUT_BUDGET_AFTER_ACTION)));
      }
      if (res.tree) {
        state.observed(res.tree);
        return fail(`${res.error}: ${res.detail}`, textBlock(describeTree(res.tree, { budget: LAYOUT_BUDGET_AFTER_ACTION })));
      }
      return fail(`${res.error}: ${res.detail}`);
    }
    try {
      // A wait that ended on a tree has just read the screen; anything else looks again.
      const after = await lookAfter(action.op === "expect" ? res.tree : undefined);
      if (!after.ok) return giveUp(after);
      return ok(...notes(sent.note, after.note), textBlock(`${action.op} done.`), ...after.value);
    } catch (e) {
      return fail(`${action.op} was sent, but the screen could not be read: ${errorText(e)}`);
    }
  }

  const px = z.number().min(0).describe("pixels of the last observation (the last image, or the screen size the last layout stated)");

  const tools: SdkMcpToolDefinition<any>[] = [
    tool("screen", "Take a fresh screenshot of the phone: the image, the on-screen text (OCR) with pixel boxes and, on Android, the layout list. "
      + "Images are expensive: on Android prefer layout to look, and use screen when pixels matter (colours, pictures, icons without labels, "
      + "checking how something looks) or when the layout is thin. On iOS this is the way to look. Pixel coordinates then refer to this image.",
      { ocr: z.boolean().optional().describe("include OCR text boxes (default true)") },
      async ({ ocr }) => {
        try {
          const r = await withReconnect(rc, () => attemptHub(() => hub.getFrame({ ocr: ocr ?? true, a11y: true, maxSide: SCREEN_MAX_SIDE, quietMs: QUIET_MS, runId })));
          if (!r.ok) return giveUp(r);
          state.offline = undefined;
          state.shown(r.value);
          return ok(...notes(r.note), imageBlock(r.value), textBlock(describeFrame(r.value)));
        } catch (e) {
          return fail(errorText(e));
        }
      }, { annotations: { readOnlyHint: true } }),

    tool("layout", "Android: read the screen as text, with no image — the full layout list from the accessibility tree (each node's text or "
      + "description, clickable/editable, and its centre in px). Cheap: use it to look before acting and to check a result. It cannot show colours, "
      + "pictures or unlabelled icons; call screen for those or when the layout is thin. Pixel coordinates then refer to the screen size it states. "
      + "Fails with unsupported_on_platform on iOS or when the accessibility service is off: use screen.",
      {},
      async () => {
        const unsupported = () => fail("unsupported_on_platform: this phone has no layout tree (iOS, or the Android accessibility service is off). Use screen instead.");
        if (state.support.tree === false || !hub.getTree) return unsupported();
        try {
          const r = await withReconnect(rc, () => attemptHub(readTree));
          if (!r.ok) return giveUp(r);
          state.offline = undefined;
          if (!r.value) return unsupported();
          const n = labelledCount(r.value);
          const text = describeTree(r.value);
          state.observed(r.value);
          return ok(...notes(r.note, n < THIN_TREE_NODES ? `Only ${n} labelled node${n === 1 ? "" : "s"}: call screen to see what is there.` : null), textBlock(text));
        } catch (e) {
          return fail(errorText(e));
        }
      }, { annotations: { readOnlyHint: true } }),

    tool("tap", "Tap a point given in pixels of the last observation (the last image, or the screen size the last layout stated).", { x: px, y: px }, async ({ x, y }) => {
      const p = norm(x, y);
      return typeof p === "string" ? fail(p) : act({ op: "tap", ...p });
    }),

    tool("tap_text", "Find text on screen (layout nodes and OCR, case-insensitive, exact matches first) and tap its centre. Prefer this over raw tap.",
      { text: z.string().min(1), occurrence: z.number().int().min(1).optional().describe("1 = topmost match") },
      async ({ text, occurrence }) => {
        if (!state.space) return fail(norm(0, 0) as string);
        return act({ op: "tap_text", text, ...(occurrence ? { occurrence } : {}) });
      }),

    tool("long_press", "Press and hold a point given in pixels of the last observation.",
      { x: px, y: px, holdMs: z.number().int().min(300).max(5000).optional() },
      async ({ x, y, holdMs }) => {
        const p = norm(x, y);
        return typeof p === "string" ? fail(p) : act({ op: "long_press", ...p, ...(holdMs ? { holdMs } : {}) });
      }),

    tool("swipe", "Drag from (x1,y1) to (x2,y2), pixels of the last observation. Swipe up (y2 < y1) to scroll down.",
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

    tool("wait_for", "Wait until text appears on screen (or disappears with absent: true). On Android the phone itself watches for it, so a "
      + "long timeout costs nothing while waiting.",
      { text: z.string().min(1), timeoutMs: z.number().int().min(0).max(60000).optional(), absent: z.boolean().optional() },
      async ({ text, timeoutMs, absent }) => act({ op: "expect", text, ...(timeoutMs !== undefined ? { timeoutMs } : {}), ...(absent ? { absent } : {}) })),

    tool("save_screenshot", "Save what is on the phone's screen right now to the gallery as a screenshot (Android: Pictures/Screenshots). Use "
      + "this whenever a task needs a screenshot — never try key combinations, Quick Settings tiles or other workarounds. Then attach it from the "
      + "gallery (newest image).",
      {},
      async () => {
        const sent = await perform({ op: "screenshot" });
        if ("failed" in sent) return sent.failed;
        const { res } = sent;
        if (res.ok) {
          const name = res.saved?.name ?? "the screenshot";
          return ok(...notes(sent.note), textBlock(`Saved ${name} to the phone's gallery (Pictures/Screenshots). The screen did not change; `
            + "to send or share it, open the app, use its attach or gallery button and pick the newest image."));
        }
        if (res.error !== "unsupported_on_platform") return fail(`${res.error}: ${res.detail}`);
        return fail(input.platform === "ios"
          ? `unsupported_on_platform: ${res.detail}. On iOS, if the user has a Shortcut that uses the "Take Screenshot" action, run it with `
            + "run_shortcut; otherwise call finish with outcome \"failed\" and ask the user to create one. Do not try button or key combinations."
          : `unsupported_on_platform: ${res.detail}. Do not work around it (key combinations, Quick Settings, settings changes): call finish with `
            + "outcome \"failed\" and say the phone app cannot save screenshots (it may need an update, or screen sharing is off).");
      }),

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
