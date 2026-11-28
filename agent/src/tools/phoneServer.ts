// The in-process MCP server "phone". Claude sees each tool as mcp__phone__<name>.
// One pixel space per run, the VIEW: the phone screen scaled so its longest side is 1024 (1440×3200 → 461×1024; see
// RunState.view). Screenshots are fetched at that size, OCR boxes, layout lists and diffs are reported in it, and the
// pointer tools (and steps) take it and convert with pxToNorm.
// Tree-first: on phones that answer tree requests (Android with the accessibility service), an action returns the layout
// as text (a diff when little changed) and no image, unless the layout is thin.
import { createSdkMcpServer, type McpSdkServerConfigWithInstance, type SdkMcpToolDefinition, tool } from "@anthropic-ai/claude-agent-sdk";
import {
  Action, type ActionError, type ActionInput, APPROVAL_TTL_MS, type Frame, hubErrorCode, KeyName, Mod, type PointerMode, RecipeDraft, type RigStatus,
  type RunEvent, type SaveRecipeRequest, type SaveRecipeResponse, type StartAgentRun, SystemAction, type TreeSnapshot,
} from "@phonepilot/contracts";
import { type ActionResult, nodeLabel, performAction, pxToNorm, QUIET_MS, usefulNodes, VIEW_MAX_SIDE } from "@phonepilot/core";
import { z } from "zod";
import { type CallToolResult, type Content, fail, imageBlock, ok, textBlock } from "./result.js";
import { blankNotice, diffLayouts, diffText, LAYOUT_BUDGET_AFTER_ACTION, LAYOUT_BUDGET_SCREEN, layoutLines } from "./layout.js";
import { type Attempt, attemptHub, clickerSummary, type LostCode, offlineCode, type Reconnected, withReconnect } from "./reconnect.js";
import type { LayoutSnapshot, RunState } from "./state.js";
import { type AgentHub, TASK_HTTP_TIMEOUT_MS, UNLOCK_HTTP_TIMEOUT_MS, WAKE_HTTP_TIMEOUT_MS, waitHttpTimeoutMs } from "../hubHttp.js";
import { ownerActionsText } from "../userActions.js";

/** An `action` run event: what the AI did on the phone, for the user's timeline (contracts RunEvent). */
export type ActionEvent = Extract<RunEvent, { type: "action" }>;

/** Longest side of every screenshot: the view space, so the image's pixels are the pixels the pointer tools take. */
export const SCREEN_MAX_SIDE = VIEW_MAX_SIDE;
const MAX_OCR_LINES = 200;
/** A layout with fewer labelled nodes than this says too little (a game, a video, a canvas): an image is attached. */
export const THIN_TREE_NODES = 4;
/**
 * The longest single hub call a tool makes: a 60 s phone-side wait (wait_for, an expect step) with the longest settle,
 * which may first wake the phone on the hub (waitHttpTimeoutMs: 60 + 5 + 30 + 65 = 160 s). Other task requests allow
 * TASK_HTTP_TIMEOUT_MS (95 s). Every tool deadline below stays above the hub calls it contains.
 */
export const LONGEST_HUB_WAIT_MS = Math.max(waitHttpTimeoutMs({ timeoutMs: 60_000, maxSettleMs: 5_000 }), TASK_HTTP_TIMEOUT_MS);
/**
 * No tool call may hang a run: 180 s, above LONGEST_HUB_WAIT_MS (160 s). Other long ones: about 75 s riding out a
 * reconnect, plus a wake of the phone on the hub inside one of its requests.
 */
export const TOOL_DEADLINE_MS = 180_000;
/** request_approval waits for a person: the approval TTL plus slack. */
export const APPROVAL_DEADLINE_MS = APPROVAL_TTL_MS + 120_000;
/** Most actions one steps call runs. */
export const MAX_STEPS = 10;
/** The expect timeouts and waits of one steps call may add up to this much. */
export const STEPS_WAIT_BUDGET_MS = 60_000;
/** steps: the usual deadline plus its wait budget. */
export const STEPS_DEADLINE_MS = TOOL_DEADLINE_MS + STEPS_WAIT_BUDGET_MS;
/** steps starts no new step this close to its deadline, so a timed-out call never keeps acting in the background. */
const STEPS_MARGIN_MS = 15_000;
/**
 * wake_phone: the hub's bring-up (up to about a minute, WAKE_HTTP_TIMEOUT_MS 80 s) plus a look afterwards (a look's
 * requests allow TASK_HTTP_TIMEOUT_MS, 95 s, though right after a bring-up the hub does not run another): 130 s.
 */
export const WAKE_DEADLINE_MS = Math.max(WAKE_HTTP_TIMEOUT_MS, TASK_HTTP_TIMEOUT_MS) + 35_000;
/**
 * unlock_phone: typing the code (UNLOCK_HTTP_TIMEOUT_MS 45 s) plus a look afterwards, whose request may itself wake the
 * phone on the hub (TASK_HTTP_TIMEOUT_MS 95 s): 125 s.
 */
export const UNLOCK_DEADLINE_MS = Math.max(UNLOCK_HTTP_TIMEOUT_MS, TASK_HTTP_TIMEOUT_MS) + 30_000;

export interface ToolContext {
  input: StartAgentRun;
  hub: AgentHub;
  api: { saveRecipe(req: SaveRecipeRequest): Promise<SaveRecipeResponse> };
  state: RunState;
  pointerMode: PointerMode;
  sleep?: (ms: number) => Promise<void>;
  /** User-visible progress line (the runner posts it as agent_text), e.g. while the phone reconnects. */
  notify?: (text: string) => Promise<void>;
  /**
   * Ends the run at once as failed with this plain-English summary. Called when the phone lost its Clicker (needs_clicker)
   * or the Clicker stayed offline through the retries: the model is not left to try again.
   */
  endRun?: (summary: string) => void;
  /** Tools added by later tasks (request_approval). */
  extraTools?: SdkMcpToolDefinition<any>[];
  /** The phone's native screen size (hub status), which fixes the view space before the first look. */
  screen?: { w: number; h: number };
  /** The run's cancel / stop signal: steps starts no further step once it fired. */
  signal?: AbortSignal;
  /** Overrides TOOL_DEADLINE_MS / APPROVAL_DEADLINE_MS (tests). */
  deadlineMs?: (toolName: string) => number;
  /**
   * Every action the AI takes on the phone (each single tool, each step of steps), with its outcome, as soon as it is
   * done. Called synchronously and never awaited: posting it must not slow the action down.
   */
  onAction?: (ev: ActionEvent) => void;
}

/** finish's answer to a failure before any look at the phone. */
export const BLIND_FAILURE = "not_recorded: you have not looked at the phone yet. The task can most likely be done: a web search "
  + "means WebSearch and WebFetch, posts on X mean the X app on the phone, and \"here\" or \"this\" means what is on the screen "
  + "now. Look at the screen, then work on the task. If it still cannot be done, call finish again and say what you saw.";

const DEADLINES: Record<string, number> = {
  request_approval: APPROVAL_DEADLINE_MS, steps: STEPS_DEADLINE_MS, wake_phone: WAKE_DEADLINE_MS, unlock_phone: UNLOCK_DEADLINE_MS,
};
const deadlineFor = (name: string) => DEADLINES[name] ?? TOOL_DEADLINE_MS;

/**
 * Every tool call ends: after its deadline the model gets a timeout error and the run goes on (the stuck call is left to
 * the HTTP timeouts). Start and end count as progress for the run watchdog.
 * Every phone tool result passes through here, so this is also where the AI hears what the person did on the phone by
 * hand during the call (the owner actions the hub client queued on the run's state): a text block is appended, and the
 * last look is dropped so no pointer action runs on a picture the person has since changed.
 */
export function withDeadline(t: SdkMcpToolDefinition<any>, state: RunState, ms: number): SdkMcpToolDefinition<any> {
  return {
    ...t,
    handler: async (args, extra) => {
      state.touch();
      if (t.name !== "finish") state.phoneCalls++;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<CallToolResult>((resolve) => {
        timer = setTimeout(() => resolve(fail(`timeout: ${t.name} did not finish within ${ms / 1000} s. Look at the screen and decide again `
          + "(wake_phone if the screen is dark or the phone stopped answering).")), ms);
      });
      try {
        const result = await Promise.race([t.handler(args, extra), timeout]);
        if (t.name === "finish") return result;
        const owner = state.takeOwnerActions();
        if (!owner.length) return result;
        state.invalidateView();
        return { ...result, content: [...result.content, textBlock(ownerActionsText(owner, state.view))] };
      } finally {
        clearTimeout(timer);
        state.touch();
      }
    },
  };
}

/** The ActionError for a lost connection (needs_clicker travels as bridge_offline, as in core's performAction). */
const lostError = (code: LostCode): ActionError => (code === "needs_clicker" ? "bridge_offline" : code);

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A sleep that ends early once `signal` fires (the reconnect waits: a stopped run does not sit out a 15 s backoff). */
export function abortableSleep(sleep: (ms: number) => Promise<void>, ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return sleep(ms);
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      signal.removeEventListener("abort", done);
      resolve();
    };
    signal.addEventListener("abort", done, { once: true });
    void sleep(ms).then(done, done);
  });
}

/** `w×h px view` once per observation. */
const viewName = (view: { w: number; h: number }) => `${view.w}×${view.h} px view`;
/** An image within a pixel of the view is the view (phones round the scaled size either way). */
const isView = (img: { w: number; h: number }, view: { w: number; h: number }) => Math.abs(img.w - view.w) <= 1 && Math.abs(img.h - view.h) <= 1;

function layoutSection(nodes: TreeSnapshot["a11y"], view: { w: number; h: number }, budget: number): string {
  const { lines, shown, total } = layoutLines(nodes, view, budget);
  return lines.length
    ? `Layout (accessibility tree; exact text; px centres):\n${lines.join("\n")}${shown < total ? `\n… ${total - shown} more nodes not shown` : ""}`
    : "Layout: no labelled nodes.";
}

/**
 * Text that goes with each screenshot: a blank-image notice, the foreground app, the view space, OCR boxes and the layout
 * list, all in px of the view (`view`, the run's fixed space; the image normally has exactly that size).
 */
export function describeFrame(frame: Frame, view: { w: number; h: number }, layoutBudget = LAYOUT_BUDGET_SCREEN): string {
  const px = (v: number, size: number) => Math.round(v * size);
  const lines = frame.ocr.slice(0, MAX_OCR_LINES).map((b) =>
    `${JSON.stringify(b.text)} x=${px(b.x, view.w)} y=${px(b.y, view.h)} w=${px(b.w, view.w)} h=${px(b.h, view.h)}`);
  const more = frame.ocr.length > MAX_OCR_LINES ? `\n… ${frame.ocr.length - MAX_OCR_LINES} more boxes` : "";
  const ocr = lines.length ? `OCR boxes (px, top-left x/y):\n${lines.join("\n")}${more}` : "OCR: no text found.";
  const parts = [
    blankNotice(frame),
    frame.fg ? `Foreground app: ${frame.fg}` : null,
    isView(frame, view) ? `Screenshot of the ${viewName(view)}.`
      : `Screenshot ${frame.w}×${frame.h} px; every coordinate here is in the ${viewName(view)} (the image scaled to it).`,
    ocr,
  ];
  if (frame.a11y) parts.push(layoutSection(frame.a11y, view, layoutBudget));
  return parts.filter((p): p is string => p !== null).join("\n");
}

/** Labelled on-screen nodes: what decides whether a layout is thin. */
export const labelledCount = (tree: TreeSnapshot) => usefulNodes(tree.a11y).filter((n) => nodeLabel(n) !== "").length;

const PIXELS_HINT = "This is text from the accessibility tree, not a picture: it has no colours, images or unlabelled icons. Call screen when you need to see pixels.";

/**
 * Text for a layout read from the accessibility tree (no image): the foreground app, the view space, then the full
 * numbered list, or a diff against `prev` when little changed (see diffLayouts). `prev` undefined = always the full list.
 */
export function describeTree(tree: TreeSnapshot, view: { w: number; h: number }, opts: { prev?: LayoutSnapshot; budget?: number } = {}): string {
  const budget = opts.budget ?? LAYOUT_BUDGET_SCREEN;
  const parts: string[] = [];
  if (tree.fg) parts.push(`Foreground app: ${tree.fg}`);
  parts.push(`Layout of the ${viewName(view)}, read from the accessibility tree (no image).`);
  if (!tree.settled) parts.push("The screen was still changing when this was read (animation, video or loading); look again if something seems missing.");
  const nodes = usefulNodes(tree.a11y);
  const d = opts.prev ? diffLayouts(opts.prev, { ...(tree.fg ? { fg: tree.fg } : {}), ...view, nodes }) : null;
  parts.push(d?.kind === "diff" ? diffText(d, view, budget) : layoutSection(tree.a11y, view, budget));
  parts.push(PIXELS_HINT);
  return parts.join("\n");
}

const errorText = (e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  const code = hubErrorCode(e);
  return code && !msg.startsWith(code) ? `${code}: ${msg}` : msg;
};

const px = z.number().min(0).describe("px of the view (the run's fixed pixel space that every observation states)");

/** One action for the steps tool: the Action format, with pointer coordinates in px of the view. */
export const Step = z.discriminatedUnion("op", [
  z.object({ op: z.literal("open_app"), name: z.string().min(1) }),
  z.object({ op: z.literal("tap_text"), text: z.string().min(1), occurrence: z.number().int().min(1).optional() }),
  z.object({ op: z.literal("tap"), x: px, y: px }),
  z.object({ op: z.literal("long_press"), x: px, y: px, holdMs: z.number().int().min(300).max(5000).optional() }),
  z.object({ op: z.literal("swipe"), x1: px, y1: px, x2: px, y2: px, durationMs: z.number().int().min(50).max(3000).optional() }),
  z.object({ op: z.literal("type"), text: z.string().min(1).max(4000) }),
  z.object({ op: z.literal("key"), key: KeyName, mods: z.array(Mod).max(4).optional() }),
  z.object({ op: z.literal("system"), action: SystemAction }),
  z.object({ op: z.literal("run_shortcut"), name: z.string().min(1) }),
  z.object({ op: z.literal("expect"), text: z.string().min(1), timeoutMs: z.number().int().min(0).max(60000).optional(), absent: z.boolean().optional() }),
  z.object({ op: z.literal("wait"), ms: z.number().int().min(0).max(30000) }),
  z.object({ op: z.literal("screenshot") }),
]);
export type Step = z.infer<typeof Step>;

/** Default expect timeout (contracts Action), counted against the steps wait budget. */
const EXPECT_DEFAULT_MS = 8000;
const stepWaitMs = (s: Step) => (s.op === "expect" ? s.timeoutMs ?? EXPECT_DEFAULT_MS : s.op === "wait" ? s.ms : 0);

/** A step's target for the summary: `"Search"`, `WhatsApp`, `461,900`. */
function stepTarget(s: Step): string {
  switch (s.op) {
    case "open_app": case "run_shortcut": return s.name;
    case "tap_text": case "type": case "expect": return JSON.stringify(s.text.length > 40 ? `${s.text.slice(0, 39)}…` : s.text);
    case "tap": case "long_press": return `${s.x},${s.y}`;
    case "swipe": return `${s.x1},${s.y1}→${s.x2},${s.y2}`;
    case "key": return s.key;
    case "system": return s.action;
    case "wait": return `${s.ms} ms`;
    case "screenshot": return "";
  }
}

export function buildPhoneTools(ctx: ToolContext): SdkMcpToolDefinition<any>[] {
  const { hub, state, input } = ctx;
  const sleep = ctx.sleep ?? realSleep;
  const runId = input.runId;
  // Reconnect waits end at once on a cancel, and withReconnect then sends nothing more.
  const rc = {
    sleep: (ms: number) => abortableSleep(sleep, ms, ctx.signal),
    ...(ctx.signal ? { signal: ctx.signal } : {}),
    ...(ctx.notify ? { notify: ctx.notify } : {}),
    // A phone still offline after the backoff is brought up once (screen on, unlocked, sharing) before giving up.
    ...(hub.wake ? { wake: () => hub.wake!({ runId }) } : {}),
  };
  const notes = (...n: (string | null)[]) => n.filter((x): x is string => x !== null).map((x) => textBlock(x));
  if (ctx.screen) state.ensureView(ctx.screen);

  /**
   * Retries ran out, or the phone has no Clicker: remember it for the run's summary and tell the model to stop. Without
   * its Clicker (needs_clicker, or bridge_offline after the retries) the run ends here with a plain-English summary.
   */
  function giveUp(r: Extract<Reconnected<unknown>, { ok: false }>): CallToolResult {
    // The run was stopped: nothing to remember for its summary (the stop reason decides it).
    if (r.code === "cancelled") return fail(r.message);
    const plain = clickerSummary(r.code, r.waitedMs);
    if (plain) {
      state.offline = { code: r.code, summary: plain };
      ctx.endRun?.(plain);
      return fail(`${r.message}\n${plain}\nThe run cannot continue: call finish with outcome "failed" and exactly this summary. Do not retry.`);
    }
    state.offline = { code: r.code, summary: r.message };
    if (r.code === "phone_offline" && !hub.wake) {
      return fail(`${r.message}\nCall wake_phone if you have not yet; if the phone still does not answer, call finish with outcome "failed" `
        + "and say the phone is offline (its Phonepilot app is not connected) and what it needs.");
    }
    return fail(`${r.message}\nThe phone could not be brought back, so the run cannot continue: call finish with outcome "failed" and say `
      + "the phone is offline (its Phonepilot app is not connected to the server) and what it needs.");
  }

  /** A screenshot at the view's size (the phone may round a pixel either way). */
  async function show(): Promise<Frame> {
    const frame = await hub.getFrame({ ocr: true, a11y: true, maxSide: SCREEN_MAX_SIDE, quietMs: QUIET_MS, runId });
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

  /** The text for a frame Claude is shown (records it first, which fixes the view if this is the first look). */
  function frameText(frame: Frame, budget?: number): string {
    state.shown(frame);
    return describeFrame(frame, state.view!, budget);
  }

  /** The text for a tree Claude is told about, a diff against the last look when `diff` (records it afterwards). */
  function treeText(tree: TreeSnapshot, opts: { diff?: boolean; budget?: number } = {}): string {
    const view = state.ensureView(tree);
    const text = describeTree(tree, view, { ...(opts.budget !== undefined ? { budget: opts.budget } : {}),
      ...(opts.diff && state.prevLayout ? { prev: state.prevLayout } : {}) });
    state.observed(tree);
    return text;
  }

  const NO_VIEW = "call screen first (or layout on Android): pointer tools need a look at the screen before they act";
  const STALE_VIEW = "look again first (layout on Android, or screen): the person used the phone after your last look, so the screen "
    + "you saw is out of date";
  const noView = () => (state.viewStale ? STALE_VIEW : NO_VIEW);

  /**
   * A point in px of the view → normalized, or an error message. Even when the hub status fixed the view up front, a
   * point needs a look at the screen first: nothing is tapped blind.
   */
  function norm(x: number, y: number): { x: number; y: number } | string {
    const v = state.view;
    if (!v || !state.observation) return noView();
    if (x < 0 || y < 0 || x > v.w || y > v.h) return `point (${x}, ${y}) is outside the ${viewName(v)}`;
    return pxToNorm({ x, y }, v);
  }

  /** Tells the user's timeline what the AI just did (never awaited; a failed post is the runner's to log). */
  function report(action: Action, ok: boolean, error?: ActionError, detail?: string): void {
    if (!ctx.onAction) return;
    try {
      ctx.onAction({ type: "action", action, ok, ...(error ? { error } : {}), ...(detail ? { detail: detail.slice(0, 500) } : {}) });
    } catch {
      // the timeline must never break an action
    }
  }

  /**
   * Runs an action, riding out a brief disconnect. `failed` = no ActionResult (gave up, no Clicker, or an unexpected error).
   * This is the one place every phone action goes through (single tools, each step of steps, save_screenshot), so it is
   * also where each one is reported to the user's timeline as an `action` run event.
   */
  async function perform(action: ActionInput): Promise<{ res: ActionResult; note: string | null } | { failed: CallToolResult }> {
    let parsed: Action | undefined;
    try {
      parsed = Action.parse(action);
      const a = parsed;
      // An offline phone or Clicker means the action did not get through; it is sent again once they are back.
      // needs_clicker (core reports it as bridge_offline + needsClicker) is never sent again.
      const sent = await withReconnect(rc, async (): Promise<Attempt<ActionResult>> => {
        const o = state.observation;
        const r = await performAction(a, {
          hub, platform: input.platform, pointerMode: ctx.pointerMode, runId, sleep, support: state.support,
          ...(state.lastFrame ? { lastFrame: state.lastFrame } : {}), ...(o ? { lastScreen: { w: o.w, h: o.h } } : {}),
        });
        const code: LostCode | null = r.ok ? null : r.needsClicker ? "needs_clicker" : offlineCode(r.error);
        return code && !r.ok ? { offline: code, detail: r.detail } : { value: r };
      });
      if (!sent.ok) {
        if (sent.code !== "cancelled") report(a, false, lostError(sent.code), sent.message);
        return { failed: giveUp(sent) };
      }
      state.offline = undefined;
      const res = sent.value;
      if (res.ok) report(a, true, undefined, res.launched ? `opened ${res.launched.label}` : res.saved ? `saved ${res.saved.name}` : undefined);
      else report(a, false, res.error, res.detail);
      return { res, note: sent.note };
    } catch (e) {
      if (parsed) report(parsed, false, "bridge_error", errorText(e));
      return { failed: fail(`bridge_error: ${errorText(e)}`) };
    }
  }

  /**
   * What the model sees after an action: the layout as text when the phone has a tree with enough labelled nodes (a
   * diff when little changed), else a screenshot with OCR and layout. `reuse` is a tree the action already read.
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
      if (n >= THIN_TREE_NODES) return { ok: true, value: [textBlock(treeText(tree, { diff: true, budget: LAYOUT_BUDGET_AFTER_ACTION }))], note };
      why = `The layout has only ${n} labelled node${n === 1 ? "" : "s"}, so a screenshot is attached.`;
    }
    const after = await withReconnect(rc, () => attemptHub(show));
    if (!after.ok) return after;
    const blocks = [...(why ? [textBlock(why)] : []), imageBlock(after.value), textBlock(frameText(after.value, LAYOUT_BUDGET_AFTER_ACTION))];
    return { ok: true, value: blocks, note: note ?? after.note };
  }

  /** The screen a failed action ended on, as content (a frame or a full layout), or nothing. */
  function failedScreen(res: Extract<ActionResult, { ok: false }>): Content[] {
    if (res.frame) return [imageBlock(res.frame), textBlock(frameText(res.frame, LAYOUT_BUDGET_AFTER_ACTION))];
    if (res.tree) return [textBlock(treeText(res.tree, { budget: LAYOUT_BUDGET_AFTER_ACTION }))];
    return [];
  }

  /** A tree the action read at its end, which is the current screen: expect's wait, open_app's settle. */
  const endTree = (op: ActionInput["op"], res: ActionResult) => (op === "expect" || op === "open_app" ? res.tree : undefined);
  const doneText = (op: ActionInput["op"], res: ActionResult) =>
    res.ok && res.launched ? `${op} done: opened ${res.launched.label} (${res.launched.pkg}).` : `${op} done.`;

  async function act(action: ActionInput): Promise<CallToolResult> {
    const sent = await perform(action);
    if ("failed" in sent) return sent.failed;
    const { res } = sent;
    if (!res.ok) return fail(`${res.error}: ${res.detail}`, ...failedScreen(res));
    try {
      const after = await lookAfter(endTree(action.op, res));
      if (!after.ok) return giveUp(after);
      return ok(...notes(sent.note, after.note), textBlock(doneText(action.op, res)), ...after.value);
    } catch (e) {
      return fail(`${action.op} was sent, but the screen could not be read: ${errorText(e)}`);
    }
  }

  /** The phone's screen state as the hub reports it after a bring-up ("on", "locked", …), or null when it does not say. */
  function screenState(status: RigStatus): string | null {
    const phones = status.phones ?? [];
    const me = phones.find((p) => (input.phoneId ? p.id === input.phoneId : p.active));
    return me?.screen ?? null;
  }

  /**
   * wake_phone / unlock_phone: the hub's bring-up routes, then a fresh look like the other action tools. Not retried: a
   * bring-up is itself the cure for an offline or dark phone, and it already takes up to a minute.
   */
  async function bringUp(kind: "wake" | "unlock"): Promise<CallToolResult> {
    const name = `${kind}_phone`;
    const route = kind === "wake" ? hub.wake : hub.unlock;
    if (!route) return fail(`unsupported_on_platform: the server cannot ${kind} this phone yet. Look at the screen and carry on from there.`);
    try {
      await ctx.notify?.(kind === "wake" ? "Waking the phone (screen on, unlock, screen sharing)." : "Unlocking the phone with its saved code.");
    } catch {
      // a lost notice must not stop the bring-up
    }
    let status: RigStatus;
    try {
      status = await route.call(hub, { runId });
    } catch (e) {
      const code = hubErrorCode(e);
      const msg = errorText(e);
      if (code === "needs_clicker") {
        return giveUp({ ok: false, code, detail: msg, message: `needs_clicker: ${clickerSummary(code)} (${msg})`, waitedMs: 0 });
      }
      if (code === "phone_locked") {
        return fail(`${msg}\nThe phone stayed locked: the saved unlock code did not work, or no unlock code is saved for this phone. There is no `
          + "way past the lock screen without it (you do not know the code; do not try to type or guess one). Call finish with outcome \"failed\" "
          + "and say the phone is locked and its unlock code needs to be saved or checked on the website.");
      }
      if (code === "bridge_offline") {
        return fail(`${msg}\nThe Phonepilot Keyboard is offline, so it cannot wake the phone now. Look at the screen again in a moment: the tools wait for `
          + "the Keyboard to come back and end the run themselves if it does not.");
      }
      if (code === "phone_offline") {
        return fail(`${msg}\nThe phone could not be brought up: its Phonepilot app did not connect to the server. If a second wake_phone `
          + "does not help, call finish with outcome \"failed\" and say the phone is offline and needs the Phonepilot app running and connected.");
      }
      return fail(`${name} failed: ${msg}. Look at the screen and decide what to do next.`);
    }
    state.offline = undefined;
    // The screen changed completely: the next layout is a full list, not a diff against the dark or locked one.
    state.prevLayout = undefined;
    const screen = screenState(status);
    const done = `${name} done${screen ? `: the phone reports its screen ${screen}` : ""}.`
      + (screen === "locked" ? " It is still locked: if a code prompt is on view, call unlock_phone." : "");
    try {
      const after = await lookAfter(undefined);
      if (!after.ok) return giveUp(after);
      return ok(...notes(after.note), textBlock(done), ...after.value);
    } catch (e) {
      return fail(`${done} The screen could not be read afterwards: ${errorText(e)}`);
    }
  }

  /** A steps entry as an Action (view px → normalized), or why it cannot run. */
  function stepAction(s: Step): ActionInput | string {
    switch (s.op) {
      case "tap": case "long_press": {
        const p = norm(s.x, s.y);
        if (typeof p === "string") return p;
        return s.op === "tap" ? { op: "tap", ...p } : { op: "long_press", ...p, ...(s.holdMs ? { holdMs: s.holdMs } : {}) };
      }
      case "swipe": {
        const a = norm(s.x1, s.y1);
        const b = norm(s.x2, s.y2);
        if (typeof a === "string") return a;
        if (typeof b === "string") return b;
        return { op: "swipe", x1: a.x, y1: a.y, x2: b.x, y2: b.y, ...(s.durationMs ? { durationMs: s.durationMs } : {}) };
      }
      default:
        return s;
    }
  }

  /** Runs steps in order through performAction, stops at the first failure, and answers with one look at the end. */
  async function runSteps(steps: Step[]): Promise<CallToolResult> {
    const waits = steps.reduce((t, s) => t + stepWaitMs(s), 0);
    if (waits > STEPS_WAIT_BUDGET_MS) {
      return fail(`bad_request: the expect timeouts and waits add up to ${waits / 1000} s; one steps call allows ${STEPS_WAIT_BUDGET_MS / 1000} s. Split it.`);
    }
    if (state.viewStale) {
      // The person changed the screen since the last look: a tap_text before anything that resets the screen (open_app,
      // system, run_shortcut) would act on a picture the AI has not seen. Pointer steps are refused by norm() below.
      const reset = steps.findIndex((st) => st.op === "open_app" || st.op === "system" || st.op === "run_shortcut");
      const byText = steps.findIndex((st) => st.op === "tap_text");
      if (byText >= 0 && (reset < 0 || byText < reset)) return fail(`bad_request: step ${byText + 1} (tap_text): ${STALE_VIEW}. Nothing was run.`);
    }
    const actions: ActionInput[] = [];
    for (const [i, s] of steps.entries()) {
      const a = stepAction(s);
      if (typeof a === "string") return fail(`bad_request: step ${i + 1} (${s.op}): ${a}. Nothing was run.`);
      actions.push(a);
    }
    const stopAt = Date.now() + (ctx.deadlineMs ?? deadlineFor)("steps") - STEPS_MARGIN_MS;
    const summary: string[] = [];
    const reconnects: string[] = [];
    const notRun = (from: number) => (from < steps.length ? [from + 1 === steps.length ? `${from + 1} not run` : `${from + 1}–${steps.length} not run`] : []);
    const line = () => `Steps: ${summary.join(" · ")}`;
    let failure: { res?: Extract<ActionResult, { ok: false }>; result?: CallToolResult } | null = null;
    let last: ActionResult | undefined;
    for (const [i, a] of actions.entries()) {
      const stop = ctx.signal?.aborted ? "cancelled: the run was stopped" : Date.now() > stopAt ? "timeout: out of time for this steps call" : null;
      if (stop) {
        summary.push(`${i + 1} ${stop}`, ...notRun(i + 1));
        return fail(`${line()}\n${stop}; nothing more was sent.`);
      }
      const sent = await perform(a);
      if ("failed" in sent) {
        summary.push(`${i + 1} failed`, ...notRun(i + 1));
        failure = { result: sent.failed };
        break;
      }
      if (sent.note) reconnects.push(sent.note);
      const { res } = sent;
      if (!res.ok) {
        summary.push(`${i + 1} failed: ${res.error} ${stepTarget(steps[i]!)}`.trimEnd(), ...notRun(i + 1));
        failure = { res };
        break;
      }
      summary.push(res.launched ? `${i + 1} ok (opened ${res.launched.label})` : `${i + 1} ok`);
      last = res;
    }
    if (failure?.result) {
      // Gave up on an offline phone or Clicker, no Clicker at all, or an unexpected error: no screen to read.
      const [first, ...rest] = failure.result.content;
      const msg = first?.type === "text" ? first.text : "the step failed";
      return { ...failure.result, content: [textBlock(`${line()}\n${msg}`), ...rest] };
    }
    if (failure?.res) {
      const res = failure.res;
      const head = `${line()}\n${res.error}: ${res.detail}`;
      const screen = failedScreen(res);
      if (screen.length) return fail(head, ...notes(...reconnects), ...screen);
      try {
        const after = await lookAfter(undefined);
        if (!after.ok) return giveUp(after);
        return fail(head, ...notes(...reconnects, after.note), ...after.value);
      } catch (e) {
        return fail(`${head}\nThe screen could not be read afterwards: ${errorText(e)}`);
      }
    }
    try {
      const lastOp = actions.at(-1)!.op;
      const after = await lookAfter(last ? endTree(lastOp, last) : undefined);
      if (!after.ok) return giveUp(after);
      return ok(textBlock(line()), ...notes(...reconnects, after.note), ...after.value);
    } catch (e) {
      return fail(`${line()}\nAll steps were sent, but the screen could not be read: ${errorText(e)}`);
    }
  }

  const tools: SdkMcpToolDefinition<any>[] = [
    tool("screen", "Take a fresh screenshot of the phone: the image (it is the view: its pixels are the px the pointer tools take), the "
      + "on-screen text (OCR) with px boxes and, on Android, the layout list. Images are expensive: on Android prefer layout to look, and use "
      + "screen when pixels matter (colours, pictures, icons without labels, checking how something looks) or when the layout is thin. On iOS "
      + "this is the way to look.",
      { ocr: z.boolean().optional().describe("include OCR text boxes (default true)") },
      async ({ ocr }) => {
        try {
          const r = await withReconnect(rc, () => attemptHub(() => hub.getFrame({ ocr: ocr ?? true, a11y: true, maxSide: SCREEN_MAX_SIDE, quietMs: QUIET_MS, runId })));
          if (!r.ok) return giveUp(r);
          state.offline = undefined;
          return ok(...notes(r.note), imageBlock(r.value), textBlock(frameText(r.value)));
        } catch (e) {
          return fail(errorText(e));
        }
      }, { annotations: { readOnlyHint: true } }),

    tool("layout", "Android: read the screen as text, with no image — the full layout list from the accessibility tree (each node's text or "
      + "description, class, clickable/editable, state flags such as checked/selected, and its centre in px of the view). Cheap: use it to look "
      + "before acting and to check a result. It cannot show colours, pictures or unlabelled icons; call screen for those or when the layout is "
      + "thin. Fails with unsupported_on_platform on iOS or when the accessibility service is off: use screen.",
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
          const text = treeText(r.value);
          return ok(...notes(r.note, n < THIN_TREE_NODES ? `Only ${n} labelled node${n === 1 ? "" : "s"}: call screen to see what is there.` : null), textBlock(text));
        } catch (e) {
          return fail(errorText(e));
        }
      }, { annotations: { readOnlyHint: true } }),

    tool("tap", "Tap one point, given in px of the view (the run's fixed pixel space). Answers with the screen after the tap. Use it "
      + "for targets without a label (an icon, a photo tile, a spot on a map); for anything with a label tap_text is more reliable. "
      + "Refused until you have looked at the screen once, and for points outside the view.",
    { x: px, y: px }, async ({ x, y }) => {
      const p = norm(x, y);
      return typeof p === "string" ? fail(p) : act({ op: "tap", ...p });
    }),

    tool("tap_text", "Find text on screen (layout nodes and OCR, case-insensitive, exact matches first) and tap its centre. Prefer this over raw tap.",
      { text: z.string().min(1), occurrence: z.number().int().min(1).optional().describe("1 = topmost match") },
      async ({ text, occurrence }) => {
        if (!state.view || !state.observation) return fail(noView());
        return act({ op: "tap_text", text, ...(occurrence ? { occurrence } : {}) });
      }),

    tool("long_press", "Press and hold one point, given in px of the view, for holdMs (default 800 ms): opens context menus, app "
      + "icon menus and selection modes. Answers with the screen afterwards.",
      { x: px, y: px, holdMs: z.number().int().min(300).max(5000).optional() },
      async ({ x, y, holdMs }) => {
        const p = norm(x, y);
        return typeof p === "string" ? fail(p) : act({ op: "long_press", ...p, ...(holdMs ? { holdMs } : {}) });
      }),

    tool("swipe", "Drag from (x1,y1) to (x2,y2), px of the view, over durationMs. Swipe up (y2 < y1) to scroll a list down, start "
      + "near the left edge and drag right to go back on iOS, start at the very top and drag down for notifications on Android. "
      + "Fails with unsupported_on_platform when the Phonepilot Keyboard is in iOS relative mouse mode. Answers with the screen afterwards.",
      { x1: px, y1: px, x2: px, y2: px, durationMs: z.number().int().min(50).max(3000).optional() },
      async ({ x1, y1, x2, y2, durationMs }) => {
        const a = norm(x1, y1);
        const b = norm(x2, y2);
        if (typeof a === "string") return fail(a);
        if (typeof b === "string") return fail(b);
        return act({ op: "swipe", x1: a.x, y1: a.y, x2: b.x, y2: b.y, ...(durationMs ? { durationMs } : {}) });
      }),

    tool("type_text", "Type text into the field that has focus (tap the field first). On Android, text that is not ASCII is pasted "
      + "through the clipboard; on iOS it fails with non_ascii_text. Does not press Enter. Answers with the screen afterwards.",
      { text: z.string().min(1).max(4000) },
      async ({ text }) => act({ op: "type", text })),

    tool("press_key", "Press one key on the Phonepilot Keyboard, optionally with modifiers: ENTER to submit a field, TAB to move "
      + "between fields, arrows or PAGE_DOWN to move or scroll, key 'a' with mods [GUI] for Cmd+A on iOS. Answers with the screen afterwards.",
      { key: KeyName, mods: z.array(Mod).max(4).optional() },
      async ({ key, mods }) => act({ op: "key", key, ...(mods ? { mods } : {}) })),

    tool("system", "System navigation: home, back (Android only), app_switcher, search (iOS only, opens Spotlight), keyboard_toggle (iOS only), volume_up, volume_down. An action the platform lacks fails with unsupported_on_platform.",
      { action: SystemAction }, async ({ action }) => act({ op: "system", action })),

    tool("run_shortcut", "iOS only: run a Shortcut by its exact name. It goes through Safari's shortcuts:// link (about 13 s; Spotlight can pick "
      + "the wrong shortcut) and ends on the home screen. The way to do anything a Shortcut covers.",
      { name: z.string().min(1) }, async ({ name }) => act({ op: "run_shortcut", name })),

    tool("open_app", "Open an app by its name (or Android package name). Always the first move to get into an app: on Android the phone opens "
      + "it directly and instantly (no home screen or app drawer), from wherever you are; on iOS it goes through Spotlight. Fails with "
      + "text_not_found when no app has that name, or when several do (the error lists them: call again with the exact label or the package).",
      { name: z.string().min(1) }, async ({ name }) => act({ op: "open_app", name })),

    tool("wait_for", "Wait until text appears on screen, or disappears with absent: true, for up to timeoutMs (default 8 s, at most "
      + "60 s). Use it while something loads or sends instead of looking again and again. On Android the phone itself watches for it, "
      + "so a long timeout costs nothing while waiting. Fails with expect_timeout when time runs out; answers with the screen either way.",
      { text: z.string().min(1), timeoutMs: z.number().int().min(0).max(60000).optional(), absent: z.boolean().optional() },
      async ({ text, timeoutMs, absent }) => act({ op: "expect", text, ...(timeoutMs !== undefined ? { timeoutMs } : {}), ...(absent ? { absent } : {}) }), { annotations: { readOnlyHint: true } }),

    tool("steps", `Run up to ${MAX_STEPS} actions in order in one call, then look once: e.g. [{op:"open_app",name:"WhatsApp"}, `
      + `{op:"tap_text",text:"Search"}, {op:"type",text:"Alex"}, {op:"expect",text:"Alex Kim"}, {op:"tap_text",text:"Alex Kim"}]. `
      + "Same actions as the single tools (open_app, tap_text, tap, long_press, swipe, type, key, system, run_shortcut, expect, wait, "
      + "screenshot); tap/long_press/swipe take px of the view. Stops at the first failure and says which step failed and why. Use it for "
      + "predictable sequences, with expect checkpoints where a screen must appear; use single tools when the next step depends on what "
      + `appears. Expect timeouts and waits may add up to ${STEPS_WAIT_BUDGET_MS / 1000} s.`,
      { steps: z.array(Step).min(1).max(MAX_STEPS) },
      async ({ steps }) => runSteps(steps)),

    tool("wake_phone", "Bring the phone up: turn its screen on, unlock it with the code saved for it (the server types it; you never "
      + "type or ask for it) and start screen sharing. Takes up to about a minute. Use it whenever the screen is black with no layout, a "
      + "lock screen is showing, or the phone is offline. Answers with the screen afterwards. Fails with phone_locked when the unlock code "
      + "failed or none is saved.",
      {}, async () => bringUp("wake")),

    tool("unlock_phone", "Type the phone's saved unlock code now (the server does it; you never type or ask for the code). Use it when a lock "
      + "screen or a code prompt is on view. Answers with the screen afterwards. Fails with phone_locked when the code failed or none is saved.",
      {}, async () => bringUp("unlock")),

    tool("save_screenshot", "Save what is on the phone's screen right now to the gallery as a screenshot (Android: Pictures/Screenshots; "
      + "iPhone: Photos, taken with the keyboard's screenshot shortcut), without changing the screen. Then attach it from the gallery (newest image).",
      {},
      async () => {
        const sent = await perform({ op: "screenshot" });
        if ("failed" in sent) return sent.failed;
        const { res } = sent;
        if (res.ok) {
          const where = input.platform === "ios" ? "Saved a screenshot to Photos (the newest image in Recents)"
            : `Saved ${res.saved?.name ?? "the screenshot"} to the phone's gallery (Pictures/Screenshots)`;
          return ok(...notes(sent.note), textBlock(`${where}. The screen did not change; `
            + "to send or share it, open the app, use its attach or gallery button and pick the newest image."));
        }
        if (res.error !== "unsupported_on_platform") return fail(`${res.error}: ${res.detail}`);
        return fail(input.platform === "ios"
          ? `unsupported_on_platform: ${res.detail}. On iOS, run a Shortcut that uses the "Take Screenshot" action with run_shortcut if there `
            + "is one, or take it another way, such as the AssistiveTouch menu's Screenshot item (Device, then More)."
          : `unsupported_on_platform: ${res.detail}. The Phonepilot app could not save it (it may need an update, or screen sharing is off: `
            + "wake_phone restarts sharing). Take it another way, such as the Screenshot tile in Quick Settings or the Screenshot "
            + "button in the recent-apps screen.");
      }),

    tool("save_recipe", "Save the task as a replayable recipe draft that the user reviews and promotes (they see it as a routine). It "
      + "replays with no model in the loop. Steps use the action format with NORMALIZED coordinates (0..1 = px of the view divided by "
      + "its width or height), not px; prefer tap_text, put an expect after every screen change, and use {{param}} in text for values "
      + "that change between runs. The recipes skill has the full format. Fails with invalid recipe and the reason when a step does not parse.",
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

    tool("finish", "End the run. Call exactly once, after the last action: nothing runs after it. The summary is shown to the user as "
      + "written, so make it short and plain, include any answer they asked for, and leave out error codes and ids.",
      { outcome: z.enum(["succeeded", "failed"]), summary: z.string().min(1).max(2000) },
      async ({ outcome, summary }) => {
        if (outcome === "failed" && state.phoneCalls === 0 && !state.blindFailureNudged) {
          // A run once gave up on its first turn ("I can't run a web search from here") without looking at the phone.
          // Turn that down once; a second failure is accepted, so a task that really cannot be done still ends.
          state.blindFailureNudged = true;
          return fail(BLIND_FAILURE);
        }
        state.finish = { outcome, summary };
        return ok(textBlock("Recorded. Stop now."));
      }),

    ...(ctx.extraTools ?? []),
  ];
  return tools.map((t) => withDeadline(t, state, (ctx.deadlineMs ?? deadlineFor)(t.name)));
}

/**
 * The MCP layer's own per-call limit, above every tool deadline (withDeadline) so the model always gets our timeout
 * message, never the transport's.
 */
export const MCP_TIMEOUT_MS = Math.max(APPROVAL_DEADLINE_MS, STEPS_DEADLINE_MS, TOOL_DEADLINE_MS, WAKE_DEADLINE_MS, UNLOCK_DEADLINE_MS) + 30_000;

/**
 * alwaysLoad: the phone tools are the whole job, so they are never deferred behind tool search (a deferred tool costs a
 * search turn before its first use).
 */
export function createPhoneServer(ctx: ToolContext): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({ name: "phone", tools: buildPhoneTools(ctx), alwaysLoad: true, timeout: MCP_TIMEOUT_MS });
}
