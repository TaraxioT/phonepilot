import { HubError, type RigStatus, type SaveRecipeRequest, type StartAgentRun } from "@phonepilot/contracts";
import { box, FakeHub, node, virtualSleep } from "@phonepilot/core/testing";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { RunState } from "../src/tools/state.js";
import type { CallToolResult } from "../src/tools/result.js";
import {
  type ActionEvent, buildPhoneTools, LONGEST_HUB_WAIT_MS, MCP_TIMEOUT_MS, STEPS_DEADLINE_MS, TOOL_DEADLINE_MS, type ToolContext, UNLOCK_DEADLINE_MS,
  WAKE_DEADLINE_MS,
} from "../src/tools/phoneServer.js";
import { TASK_HTTP_TIMEOUT_MS, UNLOCK_HTTP_TIMEOUT_MS, WAKE_HTTP_TIMEOUT_MS, waitHttpTimeoutMs } from "../src/hubHttp.js";
import type { AgentHub } from "../src/hubHttp.js";
import type { OwnerAction } from "../src/userActions.js";

const agentRun: StartAgentRun = { runId: "run_01", rigId: "rig_01", kind: "agent", prompt: "Open Settings", platform: "ios" };

function setup(frames: ConstructorParameters<typeof FakeHub>[0] = [{ w: 512, h: 1024 }], input: StartAgentRun = agentRun,
  deadlineMs?: number, extra: Partial<ToolContext> = {}, prep?: (hub: FakeHub & AgentHub) => void) {
  const hub: FakeHub & AgentHub = new FakeHub(frames);
  prep?.(hub);
  const saved: SaveRecipeRequest[] = [];
  const state = new RunState();
  const clock = virtualSleep();
  const notes: string[] = [];
  const ctx: ToolContext = {
    input, hub, state, pointerMode: "abs_mouse", sleep: clock.sleep, notify: async (t) => void notes.push(t),
    ...(deadlineMs ? { deadlineMs: () => deadlineMs } : {}), ...extra,
    api: { saveRecipe: async (req) => (saved.push(req), { recipeId: req.recipeId ?? "rcp_1", version: req.recipeId ? 4 : 1 }) },
  };
  const tools = new Map(buildPhoneTools(ctx).map((t) => [t.name, t]));
  const call = (name: string, args: Record<string, unknown> = {}) => {
    const t = tools.get(name);
    if (!t) throw new Error(`no tool ${name}`);
    // The SDK validates tool input against the schema before calling the handler; do the same here.
    const parsed = z.object(t.inputSchema).safeParse(args);
    if (!parsed.success) return Promise.resolve({ isError: true, content: [{ type: "text", text: `schema: ${parsed.error.message}` }] } as CallToolResult);
    return t.handler(parsed.data as never, {}) as Promise<CallToolResult>;
  };
  return { hub, saved, state, tools, call, slept: clock.slept, notes };
}

const text = (r: CallToolResult) => r.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");
const images = (r: CallToolResult) => r.content.filter((c) => c.type === "image");

describe("phone tools", () => {
  it("exposes exactly the agreed tool names, screen marked read-only", () => {
    const { tools } = setup();
    expect([...tools.keys()].sort()).toEqual(["finish", "layout", "long_press", "open_app", "press_key", "run_shortcut", "save_recipe",
      "save_screenshot", "screen", "steps", "swipe", "system", "tap", "tap_text", "type_text", "unlock_phone", "wait_for", "wake_phone"].sort());
    expect(tools.get("screen")!.annotations?.readOnlyHint).toBe(true);
    expect(tools.get("layout")!.annotations?.readOnlyHint).toBe(true);
  });

  it("screen returns image + OCR text with px boxes of the view (the image's own size)", async () => {
    const { call, hub, state } = setup([{ w: 512, h: 1024, ocr: [box("Settings", 0.1, 0.2, 0.2, 0.04)] }]);
    const r = await call("screen");
    expect(r.isError).toBeFalsy();
    expect(images(r)).toEqual([{ type: "image", data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64"), mimeType: "image/jpeg" }]);
    expect(text(r)).toContain("Screenshot of the 512×1024 px view.");
    expect(text(r)).toMatch(/"Settings" x=51 y=205 w=102 h=41/);
    expect(hub.calls[0]).toMatchObject({ kind: "frame", opts: { ocr: true, maxSide: 1024, runId: "run_01" } });
    expect(state.lastFrame?.w).toBe(512);
    expect(state.view).toEqual({ w: 512, h: 1024 });
  });

  it("tap converts pixels using last screen size", async () => {
    const { call, hub } = setup([{ w: 512, h: 1024 }]);
    await call("screen");
    const r = await call("tap", { x: 256, y: 512 });
    expect(r.isError).toBeFalsy();
    expect(hub.commands[0]).toMatchObject({ op: "tap", x: 0.5, y: 0.5 });
  });

  it("pointer tool before screen → isError 'call screen first'", async () => {
    const { call, hub } = setup();
    for (const [name, args] of [["tap", { x: 1, y: 1 }], ["tap_text", { text: "OK" }], ["long_press", { x: 1, y: 1 }],
      ["swipe", { x1: 1, y1: 1, x2: 2, y2: 2 }]] as const) {
      const r = await call(name, args);
      expect(r.isError).toBe(true);
      expect(text(r)).toContain("call screen first");
    }
    expect(hub.calls).toHaveLength(0);
  });

  it("coordinates outside the last image are rejected", async () => {
    const { call, hub } = setup([{ w: 512, h: 1024 }]);
    await call("screen");
    const r = await call("tap", { x: 600, y: 10 });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("outside");
    expect(hub.commands).toHaveLength(0);
  });

  it("after a successful action returns a fresh screenshot at the view's size; the view never changes", async () => {
    const { call, hub, state } = setup([{ w: 512, h: 1024 }, { w: 384, h: 768 }]);
    await call("screen");
    const r = await call("tap", { x: 256, y: 512 });
    expect(images(r)).toHaveLength(1);
    expect(hub.calls.at(-1)).toMatchObject({ kind: "frame", opts: { maxSide: 1024 } });
    // An image of another size is described in the view, and pointer px stay in the view.
    expect(text(r)).toContain("Screenshot 384×768 px; every coordinate here is in the 512×1024 px view");
    expect(state.view).toEqual({ w: 512, h: 1024 });
    await call("tap", { x: 128, y: 256 });
    expect(hub.commands[1]).toMatchObject({ op: "tap", x: 0.25, y: 0.25 });
  });

  it("the rig's screen size fixes the view before the first look: 1440×3200 → 461×1024", async () => {
    const { call, hub, state } = setup([{ w: 461, h: 1024 }], agentRun, undefined, { screen: { w: 1440, h: 3200 } });
    expect(state.view).toEqual({ w: 461, h: 1024 });
    expect(text(await call("tap", { x: 10, y: 10 }))).toContain("call screen first"); // still no blind taps
    await call("screen");
    const r = await call("tap", { x: 461, y: 512 });
    expect(r.isError).toBeFalsy();
    expect(hub.commands[0]).toMatchObject({ op: "tap", x: 1, y: 0.5 });
    expect(text(r)).toContain("Screenshot of the 461×1024 px view.");
  });

  it("swipe and long_press convert both points", async () => {
    const { call, hub } = setup([{ w: 400, h: 1024 }]);
    await call("screen");
    await call("swipe", { x1: 200, y1: 768, x2: 200, y2: 256, durationMs: 400 });
    await call("long_press", { x: 100, y: 256, holdMs: 1000 });
    expect(hub.commands[0]).toMatchObject({ op: "swipe", x1: 0.5, y1: 0.75, x2: 0.5, y2: 0.25, durationMs: 400 });
    expect(hub.commands[1]).toMatchObject({ op: "long_press", x: 0.25, y: 0.25, holdMs: 1000 });
  });

  it("tool errors surface ActionError code in text", async () => {
    const { call, hub } = setup([{ w: 400, h: 800 }]);
    await call("screen");
    hub.onCommand = () => ({ ok: false, err: "ble_disconnected" });
    const r = await call("tap", { x: 10, y: 10 });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^bridge_error: /);
  });

  it("screen with the phone gone → isError phone_offline", async () => {
    const { call } = setup([new HubError("phone_offline", "no phone socket")]);
    const r = await call("screen");
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^phone_offline: /);
  });

  it("tap_text missing → text_not_found with the frame it looked at", async () => {
    const { call } = setup([{ w: 400, h: 800, ocr: [box("General")] }]);
    await call("screen");
    const r = await call("tap_text", { text: "Bluetooth" });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^text_not_found: /);
    expect(images(r)).toHaveLength(1);
  });

  it("type_text, press_key, system, run_shortcut, open_app and wait_for map to actions", async () => {
    const { call, hub } = setup([{ w: 400, h: 800, ocr: [box("Done")] }]);
    expect((await call("type_text", { text: "hi" })).isError).toBeFalsy();
    expect((await call("press_key", { key: "ENTER" })).isError).toBeFalsy();
    expect((await call("system", { action: "home" })).isError).toBeFalsy();
    expect((await call("run_shortcut", { name: "Lights" })).isError).toBeFalsy();
    expect((await call("open_app", { name: "Settings" })).isError).toBeFalsy();
    expect((await call("wait_for", { text: "Done", timeoutMs: 1000 })).isError).toBeFalsy();
    const ops = hub.commands.map((c) => c.op);
    expect(ops[0]).toBe("type");
    expect(ops[1]).toBe("key");
    expect(hub.commands[2]).toEqual({ op: "key", key: "h", mods: ["GUI"] });
  });

  it("save_recipe validates with RecipeDraft and posts /internal/recipes", async () => {
    const { call, saved } = setup();
    const bad = await call("save_recipe", { name: "Text Mom", params: {}, steps: [] });
    expect(bad.isError).toBe(true);
    expect(saved).toHaveLength(0);
    const steps = [{ op: "open_app", name: "Messages" }, { op: "tap_text", text: "Mom" }, { op: "type", text: "{{text}}" },
      { op: "expect", text: "Delivered" }];
    const ok = await call("save_recipe", { name: "Text Mom", params: { text: { description: "message body" } }, steps });
    expect(ok.isError).toBeFalsy();
    expect(text(ok)).toContain("rcp_1");
    expect(saved[0]!.runId).toBe("run_01");
    expect(saved[0]!.recipeId).toBeUndefined();
    expect(saved[0]!.draft).toMatchObject({ name: "Text Mom", platform: "ios", params: { text: { description: "message body" } } });
    expect(saved[0]!.draft.steps[1]).toEqual({ op: "tap_text", text: "Mom", occurrence: 1, approve: false });
  });

  it("save_recipe keeps params marked secret", async () => {
    const { call, saved } = setup();
    const r = await call("save_recipe", { name: "Log in", params: { pin: { description: "unlock PIN", secret: true } },
      steps: [{ op: "type", text: "{{pin}}" }] });
    expect(r.isError).toBeFalsy();
    expect(saved[0]!.draft.params).toEqual({ pin: { description: "unlock PIN", secret: true } });
  });

  it("save_recipe in a repair run adds a version to the recipe being repaired", async () => {
    const repair: StartAgentRun = { ...agentRun, kind: "repair", repair: { recipeId: "rcp_9", version: 3, failedIndex: 2, error: "expect_timeout" } };
    const { call, saved } = setup(undefined, repair);
    const r = await call("save_recipe", { name: "Fixed", params: {}, steps: [{ op: "open_app", name: "Clock" }] });
    expect(r.isError).toBeFalsy();
    expect(saved[0]!.recipeId).toBe("rcp_9");
  });

  it("finish records outcome for runAgent", async () => {
    const { call, state } = setup();
    await call("screen");
    const r = await call("finish", { outcome: "failed", summary: "Settings app is missing" });
    expect(r.isError).toBeFalsy();
    expect(state.finish).toEqual({ outcome: "failed", summary: "Settings app is missing" });
  });

  it("finish turns down one failure that comes before any look at the phone, then accepts the next", async () => {
    const { call, state } = setup();
    const first = await call("finish", { outcome: "failed", summary: "I can't run a web search from here." });
    expect(first.isError).toBe(true);
    expect(text(first)).toContain("you have not looked at the phone yet");
    expect(state.finish).toBeUndefined();
    const second = await call("finish", { outcome: "failed", summary: "Still unclear which note you mean." });
    expect(second.isError).toBeFalsy();
    expect(state.finish).toEqual({ outcome: "failed", summary: "Still unclear which note you mean." });
  });

  it("finish accepts a success with no phone calls (an answer from the chat)", async () => {
    const { call, state } = setup();
    const r = await call("finish", { outcome: "succeeded", summary: "It said 4.2.1." });
    expect(r.isError).toBeFalsy();
    expect(state.finish).toEqual({ outcome: "succeeded", summary: "It said 4.2.1." });
  });
});

describe("reconnecting after phone_offline / bridge_offline", () => {
  const BACKOFF = [2000, 4000, 8000, 15000, 15000];
  const offline = (code: "phone_offline" | "bridge_offline") => new HubError(code, "no frame within 5300 ms");

  it("screen retries a phone_offline with backoff, tells the user, and tells the model the phone came back", async () => {
    const { call, slept, notes, hub, state } = setup([offline("phone_offline"), offline("phone_offline"), { w: 512, h: 1024 }]);
    const r = await call("screen");
    expect(r.isError).toBeFalsy();
    expect(slept).toEqual([2000, 4000]);
    expect(notes).toEqual([
      "The phone is reconnecting (phone_offline); trying again in 2 s.",
      "The phone is reconnecting (phone_offline); trying again in 4 s.",
    ]);
    expect(text(r)).toMatch(/^The phone was reconnecting \(phone_offline\) and came back after 6 s\./);
    expect(images(r)).toHaveLength(1);
    expect(hub.calls.filter((c) => c.kind === "frame")).toHaveLength(3);
    expect(state.offline).toBeUndefined();
  });

  it("gives up after about 45 s with a clear message and records it on the run", async () => {
    const { call, slept, hub, state } = setup([offline("phone_offline")]);
    const r = await call("screen");
    expect(r.isError).toBe(true);
    expect(slept).toEqual(BACKOFF);
    expect(hub.calls.filter((c) => c.kind === "frame")).toHaveLength(6);
    expect(text(r)).toContain("phone_offline");
    expect(text(r)).toContain("did not reconnect within 44 s");
    expect(text(r)).toContain('call finish with outcome "failed"');
    expect(state.offline).toMatchObject({ code: "phone_offline" });
    expect(state.offline!.summary).toContain("did not reconnect within 44 s");
  });

  it("an action that fails with bridge_offline is sent again once the Clicker is back", async () => {
    const { call, hub, slept, notes } = setup([{ w: 512, h: 1024 }]);
    await call("screen");
    let n = 0;
    hub.onCommand = () => (n++ === 0 ? offline("bridge_offline") : undefined);
    const r = await call("tap", { x: 100, y: 200 });
    expect(r.isError).toBeFalsy();
    expect(hub.commands.filter((c) => c.op === "tap")).toHaveLength(2);
    expect(slept).toContain(2000);
    expect(notes).toEqual(["The Phonepilot Keyboard is reconnecting (bridge_offline); trying again in 2 s."]);
    expect(text(r)).toContain("The Phonepilot Keyboard was reconnecting (bridge_offline) and came back after 2 s.");
  });

  it("a Clicker that stays offline ends the run with a plain-English summary", async () => {
    const ended: string[] = [];
    const { call, hub, slept, state } = setup([{ w: 512, h: 1024 }], agentRun, undefined, { endRun: (t) => void ended.push(t) });
    await call("screen");
    hub.onCommand = () => offline("bridge_offline");
    const r = await call("tap", { x: 100, y: 200 });
    expect(r.isError).toBe(true);
    expect(slept).toEqual(BACKOFF);
    const plain = "The Phonepilot Keyboard is offline (it did not come back within 44 s). Check that it is plugged in and on Wi-Fi, then try again.";
    expect(ended).toEqual([plain]);
    expect(state.offline).toEqual({ code: "bridge_offline", summary: plain });
    expect(text(r)).toContain(plain);
    expect(text(r)).toContain("Do not retry.");
  });

  it("needs_clicker on an action is not retried: the run ends with the attach message", async () => {
    const ended: string[] = [];
    const { call, hub, slept, notes, state } = setup([{ w: 512, h: 1024 }], agentRun, undefined, { endRun: (t) => void ended.push(t) });
    await call("screen");
    hub.onCommand = () => new HubError("needs_clicker", "the Clicker serves iPhone now");
    const r = await call("tap", { x: 100, y: 200 });
    expect(r.isError).toBe(true);
    expect(hub.commands.filter((c) => c.op === "tap")).toHaveLength(1);
    expect(slept).toEqual([]);
    expect(notes).toEqual([]);
    const plain = "The Phonepilot Keyboard isn't attached to this phone any more. Attach it and try again.";
    expect(ended).toEqual([plain]);
    expect(state.offline).toEqual({ code: "needs_clicker", summary: plain });
    expect(text(r)).toMatch(/^needs_clicker: The Phonepilot Keyboard isn't attached/);
    expect(text(r)).toContain("the Clicker serves iPhone now");
  });

  it("needs_clicker while looking (screen, after-action look) ends the run too, without retries", async () => {
    const ended: string[] = [];
    const look = setup([new HubError("needs_clicker")], agentRun, undefined, { endRun: (t) => void ended.push(t) });
    expect((await look.call("screen")).isError).toBe(true);
    expect(look.slept).toEqual([]);
    expect(look.hub.calls.filter((c) => c.kind === "frame")).toHaveLength(1);
    const after = setup([{ w: 512, h: 1024 }, new HubError("needs_clicker", "detached")], agentRun, undefined, { endRun: (t) => void ended.push(t) });
    await after.call("screen");
    const r = await after.call("tap", { x: 100, y: 200 });
    expect(r.isError).toBe(true);
    expect(after.hub.commands.filter((c) => c.op === "tap")).toHaveLength(1);
    expect(after.state.offline?.code).toBe("needs_clicker");
    expect(ended).toEqual(Array(2).fill("The Phonepilot Keyboard isn't attached to this phone any more. Attach it and try again."));
  });

  it("a cancel during a reconnect wait stops the retries: nothing more is sent", async () => {
    const ctl = new AbortController();
    // The run is cancelled while the tool sits out the first backoff.
    const sleep = async () => void ctl.abort();
    const ended: string[] = [];
    const { call, hub, state } = setup([{ w: 512, h: 1024 }], agentRun, undefined, { signal: ctl.signal, sleep, endRun: (t) => void ended.push(t) });
    await call("screen");
    hub.onCommand = () => offline("bridge_offline");
    const r = await call("tap", { x: 100, y: 200 });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe("cancelled: the run was stopped; nothing more was sent.");
    expect(hub.commands.filter((c) => c.op === "tap")).toHaveLength(1);
    expect(state.offline).toBeUndefined();
    expect(ended).toEqual([]);
  });

  it("a cancel ends a real reconnect wait at once instead of sitting out the backoff", async () => {
    const ctl = new AbortController();
    const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    const { call, hub } = setup([{ w: 512, h: 1024 }], agentRun, undefined, { signal: ctl.signal, sleep: realSleep });
    await call("screen");
    hub.onCommand = () => offline("bridge_offline");
    const started = Date.now();
    setTimeout(() => ctl.abort(), 20);
    const r = await call("tap", { x: 100, y: 200 });
    expect(Date.now() - started).toBeLessThan(1000); // the first backoff is 2 s
    expect(text(r)).toMatch(/^cancelled: /);
    expect(hub.commands.filter((c) => c.op === "tap")).toHaveLength(1);
  });

  it("phone_offline after the retries does not end the run by itself (the model finishes)", async () => {
    const ended: string[] = [];
    const { call } = setup([offline("phone_offline")], agentRun, undefined, { endRun: (t) => void ended.push(t) });
    expect((await call("screen")).isError).toBe(true);
    expect(ended).toEqual([]);
  });

  it("a lost after-action screenshot is retried without repeating the action", async () => {
    const { call, hub } = setup([{ w: 512, h: 1024 }, offline("phone_offline"), { w: 512, h: 1024 }]);
    await call("screen");
    const r = await call("tap", { x: 100, y: 200 });
    expect(r.isError).toBeFalsy();
    expect(hub.commands.filter((c) => c.op === "tap")).toHaveLength(1);
    expect(images(r)).toHaveLength(1);
    expect(text(r)).toContain("came back after 2 s");
  });

  it("paused and busy are not retried", async () => {
    for (const code of ["paused", "busy"] as const) {
      const { call, hub, slept, notes } = setup([{ w: 512, h: 1024 }]);
      await call("screen");
      hub.onCommand = () => new HubError(code);
      const r = await call("tap", { x: 100, y: 200 });
      expect(r.isError).toBe(true);
      expect(slept).not.toContain(2000);
      expect(notes).toEqual([]);
      expect(hub.commands.filter((c) => c.op === "tap")).toHaveLength(1);
    }
  });
});

describe("tool deadline", () => {
  it("a tool call that hangs returns a timeout error instead of blocking the run", async () => {
    const { call, hub, state } = setup([{ w: 512, h: 1024 }], agentRun, 50);
    hub.getFrame = () => new Promise(() => {}); // never answers
    state.lastProgressAt = 0;
    const r = await call("screen");
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^timeout: screen did not finish within 0\.05 s/);
    expect(state.lastProgressAt).toBeGreaterThan(0); // start and end count as progress
  });
});

describe("frames ask for the layout", () => {
  it("screen and the after-action screenshot request the accessibility tree", async () => {
    const { call, hub } = setup([{ w: 512, h: 1024 }]);
    await call("screen");
    await call("tap", { x: 100, y: 200 });
    const frames = hub.calls.flatMap((c) => (c.kind === "frame" ? [c.opts] : []));
    expect(frames.length).toBeGreaterThanOrEqual(2);
    for (const o of frames) expect(o.a11y).toBe(true);
  });
});

// Android with the accessibility service: actions answer with the layout as text, not an image.
describe("tree-first observation", () => {
  const androidRun: StartAgentRun = { ...agentRun, platform: "android" };
  const chat = [
    node("Mom", 0.05, 0.05, 0.4, 0.04),
    node(undefined, 0.85, 0.05, 0.1, 0.04, { desc: "Video call", cls: "android.widget.ImageButton", clickable: true }),
    node("Hi there", 0.1, 0.5, 0.5, 0.04),
    node("Message", 0.05, 0.9, 0.7, 0.05, { cls: "android.widget.EditText", editable: true, clickable: true }),
    node(undefined, 0.85, 0.9, 0.1, 0.05, { desc: "Attach", cls: "android.widget.ImageButton", clickable: true }),
  ];
  const typed = chat.map((n) => (n.text === "Message" ? { ...n, text: "hello" } : n));
  const tree = (a11y = chat, extra = {}) => ({ w: 1000, h: 2000, fg: "com.whatsapp", a11y, ...extra });
  function android(trees: Parameters<FakeHub["useTrees"]>[0], frames: ConstructorParameters<typeof FakeHub>[0] = [{ w: 500, h: 1000 }]) {
    const s = setup(frames, androidRun);
    s.hub.useTrees(trees);
    return s;
  }

  it("layout returns the full list as text, no image, in px of the view the tree's screen fixes", async () => {
    const { call, hub, state } = android([tree()]);
    const r = await call("layout");
    expect(r.isError).toBeFalsy();
    expect(images(r)).toHaveLength(0);
    expect(text(r)).toContain("Foreground app: com.whatsapp");
    expect(text(r)).toContain("Layout of the 512×1024 px view, read from the accessibility tree (no image).");
    expect(text(r)).toContain('4. "Message" (EditText, clickable, editable) at px 205,947');
    expect(text(r)).toContain("call screen when you need to see pixels".replace("call", "Call"));
    expect(hub.calls).toEqual([{ kind: "tree", opts: { quietMs: 150, runId: "run_01" } }]);
    expect(state.view).toEqual({ w: 512, h: 1024 });
    await call("tap", { x: 256, y: 512 });
    expect(hub.commands[0]).toMatchObject({ op: "tap", x: 0.5, y: 0.5 });
  });

  it("an action answers with text only when the tree is rich; a small change comes as a diff", async () => {
    const { call, hub } = android([tree(), tree(typed)]);
    await call("layout");
    const r = await call("type_text", { text: "hello" });
    expect(r.isError).toBeFalsy();
    expect(images(r)).toHaveLength(0);
    expect(hub.calls.some((c) => c.kind === "frame")).toBe(false);
    expect(text(r)).toContain("type done.");
    expect(text(r)).toContain("Layout of the 512×1024 px view");
    expect(text(r)).toContain("Layout changes since the last look (+ added, - removed, ~ changed; px centres; 4 unchanged nodes not repeated):\n"
      + '~ "Message" → "hello" (EditText, clickable, editable) at px 205,947');
  });

  it("a new app, or many changes, sends the full list again", async () => {
    const other = [node("Inbox", 0.1, 0.1), node("Sent", 0.1, 0.2), node("Drafts", 0.1, 0.3), node("Spam", 0.1, 0.4)];
    const { call } = android([tree(), { ...tree(other), fg: "com.google.android.gm" }, { ...tree(chat), fg: "com.google.android.gm" }]);
    await call("layout");
    const r = await call("system", { action: "home" });
    expect(text(r)).toContain('Layout (accessibility tree; exact text; px centres):\n1. "Inbox"');
    const r2 = await call("system", { action: "back" });
    expect(text(r2)).toContain("Layout (accessibility tree");
    expect(text(r2)).not.toContain("Layout changes");
  });

  it("nothing changed → says so in one line", async () => {
    const { call } = android([tree()]);
    await call("layout");
    expect(text(await call("press_key", { key: "ENTER" }))).toContain("Layout unchanged since the last look (5 nodes).");
  });

  it("a thin tree gets a screenshot too, in the same view", async () => {
    const { call, hub, state } = android([tree([node("Play", 0.4, 0.5)])], [{ w: 512, h: 1024, ocr: [box("Play", 0.4, 0.5)] }]);
    await call("layout");
    const r = await call("tap", { x: 256, y: 512 });
    expect(images(r)).toHaveLength(1);
    expect(text(r)).toContain("The layout has only 1 labelled node, so a screenshot is attached.");
    expect(text(r)).toContain("Screenshot of the 512×1024 px view.");
    expect(text(r)).not.toMatch(/now refer to/);
    expect(hub.calls.at(-1)).toMatchObject({ kind: "frame", opts: { maxSide: 1024, quietMs: 150 } });
    expect(state.view).toEqual({ w: 512, h: 1024 });
  });

  it("an unsettled rich tree is still text, with a note", async () => {
    const { call } = android([tree(chat, { settled: false })]);
    await call("layout");
    const r = await call("swipe", { x1: 256, y1: 768, x2: 256, y2: 256 });
    expect(images(r)).toHaveLength(0);
    expect(text(r)).toContain("still changing");
  });

  it("unsupported_on_platform: screenshots as before, and the tree is not asked again this run", async () => {
    const { call, hub } = android([new HubError("unsupported_on_platform", "accessibility service off")]);
    await call("screen");
    const r1 = await call("tap", { x: 10, y: 10 });
    const r2 = await call("tap", { x: 10, y: 10 });
    expect(images(r1)).toHaveLength(1);
    expect(images(r2)).toHaveLength(1);
    expect(hub.calls.filter((c) => c.kind === "tree")).toHaveLength(1);
    const l = await call("layout");
    expect(l.isError).toBe(true);
    expect(text(l)).toMatch(/^unsupported_on_platform: .*Use screen instead/);
  });

  it("an iOS hub (no getTree) never asks for a tree and layout is unsupported", async () => {
    const { call, hub } = setup();
    await call("screen");
    expect(images(await call("tap", { x: 10, y: 10 }))).toHaveLength(1);
    expect((await call("layout")).isError).toBe(true);
    expect(hub.calls.some((c) => c.kind === "tree")).toBe(false);
  });

  it("tap_text works after a layout and uses the phone-side wait; wait_for reuses the tree it waited for", async () => {
    // layout reads tree 0; tap_text's wait hits tree 1; the look after it reads tree 2; wait_for's wait hits tree 3.
    const { call, hub } = android([tree(), tree(), tree(), tree([...chat, node("Delivered", 0.5, 0.6)])]);
    await call("layout");
    const r = await call("tap_text", { text: "Attach" });
    expect(r.isError).toBeFalsy();
    expect(hub.commands[0]).toMatchObject({ op: "tap", x: expect.closeTo(0.9), y: expect.closeTo(0.925) });
    const before = hub.calls.filter((c) => c.kind === "tree").length;
    const w = await call("wait_for", { text: "Delivered", timeoutMs: 30000 });
    expect(w.isError).toBeFalsy();
    expect(hub.calls.filter((c) => c.kind === "tree")).toHaveLength(before);
    expect(hub.calls.filter((c) => c.kind === "wait").at(-1)).toMatchObject({ req: { text: "Delivered", timeoutMs: 30000 } });
    expect(text(w)).toContain('+ "Delivered" (TextView) at px 307,635');
  });

  it("pixels outside the view are rejected with the view named", async () => {
    const { call } = android([tree()]);
    await call("layout");
    const r = await call("tap", { x: 1000, y: 10 });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("point (1000, 10) is outside the 512×1024 px view");
  });
});

describe("save_screenshot", () => {
  it("saves to the gallery and says how to attach it; no screen read afterwards", async () => {
    const { call, hub } = setup([{ w: 500, h: 1000 }], { ...agentRun, platform: "android" });
    hub.useScreenshots("Screenshot_20261114_101500.png");
    const r = await call("save_screenshot");
    expect(r.isError).toBeFalsy();
    expect(text(r)).toContain("Saved Screenshot_20261114_101500.png to the phone's gallery");
    expect(text(r)).toContain("newest image");
    expect(hub.calls).toEqual([{ kind: "screenshot", runId: "run_01" }]);
  });

  it("on iOS the Keyboard presses Shift-Cmd-3, which saves to Photos", async () => {
    const { call, hub } = setup();
    const r = await call("save_screenshot");
    expect(r.isError).toBeFalsy();
    expect(text(r)).toContain("Saved a screenshot to Photos");
    expect(hub.commands).toContainEqual({ op: "key", key: "3", mods: ["GUI", "SHIFT"] });
    expect(hub.calls.filter((c) => c.kind === "screenshot")).toEqual([]);
  });

  it("an Android phone that cannot save points at another way to take it, not at giving up", async () => {
    const { call, hub } = setup([{}], { ...agentRun, platform: "android" });
    hub.useScreenshots(new HubError("unsupported_on_platform", "phone app has no saveImage"));
    const r = await call("save_screenshot");
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Take it another way, such as the Screenshot tile in Quick Settings");
    expect(text(r)).not.toMatch(/Do not work around|call finish/);
  });
});

describe("open_app opens the app directly on Android", () => {
  const androidRun: StartAgentRun = { ...agentRun, platform: "android" };
  const chats = { w: 1440, h: 3200, fg: "com.whatsapp", a11y: [node("Chats", 0.05, 0.05), node("Search", 0.05, 0.1), node("Mom", 0.05, 0.2),
    node("Alex Kim", 0.05, 0.3)] };

  it("says what opened and shows the tree it settled on, with no extra read and no keys", async () => {
    const { call, hub } = setup([{}], androidRun);
    hub.useLaunch([{ label: "WhatsApp", pkg: "com.whatsapp" }]).useTrees([{ ...chats, fg: "com.android.launcher3" }, chats]);
    const r = await call("open_app", { name: "WhatsApp" });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toContain("open_app done: opened WhatsApp (com.whatsapp).");
    expect(text(r)).toContain("Foreground app: com.whatsapp");
    expect(text(r)).toContain("Layout of the 461×1024 px view");
    expect(hub.calls.map((c) => c.kind)).toEqual(["launch", "tree", "tree"]);
    expect(hub.commands).toEqual([]);
  });

  it("an unknown app fails with the phone's answer", async () => {
    const { call, hub } = setup([{}], androidRun);
    hub.useLaunch([{ label: "WhatsApp", pkg: "com.whatsapp" }]).useTrees([chats]);
    const r = await call("open_app", { name: "Signal" });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^text_not_found: no app "Signal" on the phone/);
  });
});

describe("steps", () => {
  const androidRun: StartAgentRun = { ...agentRun, platform: "android" };
  const fg = "com.whatsapp";
  const chats = { w: 1440, h: 3200, fg, a11y: [node("Chats", 0.05, 0.05), node("Search", 0.05, 0.1, 0.4, 0.04), node("Mom", 0.05, 0.2),
    node("Archived", 0.05, 0.4)] };
  const results = { w: 1440, h: 3200, fg, a11y: [node("Chats", 0.05, 0.05), node("Alex", 0.05, 0.1, 0.4, 0.04, { editable: true }),
    node("Alex Kim", 0.05, 0.3, 0.5, 0.04), node("Archived", 0.05, 0.4)] };
  const sendScreenshot = [{ op: "open_app", name: "WhatsApp" }, { op: "tap_text", text: "Search" }, { op: "type", text: "Alex" },
    { op: "expect", text: "Alex Kim" }, { op: "tap_text", text: "Alex Kim" }];

  function android(extra: Partial<ToolContext> = {}) {
    const s = setup([{ w: 461, h: 1024 }], androidRun, undefined, { screen: { w: 1440, h: 3200 }, ...extra });
    s.hub.useLaunch([{ label: "WhatsApp", pkg: fg }]).useTrees([chats, chats, results]);
    return s;
  }

  it("runs the steps in order and answers once: a per-step line and one layout", async () => {
    const { call, hub } = android();
    const r = await call("steps", { steps: sendScreenshot });
    expect(r.isError).toBeFalsy();
    expect(text(r).split("\n")[0]).toBe("Steps: 1 ok (opened WhatsApp) · 2 ok · 3 ok · 4 ok · 5 ok");
    expect(text(r)).toContain("Layout of the 461×1024 px view");
    expect(images(r)).toHaveLength(0);
    expect(hub.commands.map((c) => c.op)).toEqual(["tap", "type", "tap"]);
    expect(hub.commands[1]).toMatchObject({ op: "type", text: "Alex" });
    expect(hub.commands[2]).toMatchObject({ op: "tap", x: expect.closeTo(0.3), y: expect.closeTo(0.32) });
    expect(hub.calls.filter((c) => c.kind === "launch")).toHaveLength(1);
  });

  it("stops at the first failure, names it, and shows the screen it failed on", async () => {
    const { call, hub } = setup([{ w: 471, h: 1024, ocr: [box("General")] }]);
    await call("screen");
    const r = await call("steps", { steps: [{ op: "system", action: "home" }, { op: "tap_text", text: "Search" }, { op: "type", text: "x" },
      { op: "key", key: "ENTER" }] });
    expect(r.isError).toBe(true);
    expect(text(r).split("\n")[0]).toBe('Steps: 1 ok · 2 failed: text_not_found "Search" · 3–4 not run');
    expect(text(r)).toContain('text_not_found: "Search" (occurrence 1) not on screen');
    expect(images(r)).toHaveLength(1);
    expect(hub.commands.map((c) => c.op)).toEqual(["key"]); // home only
  });

  it("pointer steps take px of the view; a point outside it runs nothing", async () => {
    const { call, hub } = setup([{ w: 512, h: 1024 }]);
    await call("screen");
    const ok = await call("steps", { steps: [{ op: "tap", x: 256, y: 512 }, { op: "swipe", x1: 256, y1: 768, x2: 256, y2: 256 },
      { op: "long_press", x: 128, y: 256, holdMs: 900 }, { op: "wait", ms: 300 }] });
    expect(ok.isError).toBeFalsy();
    expect(hub.commands).toEqual([{ op: "tap", x: 0.5, y: 0.5, holdMs: 60 },
      { op: "swipe", x1: 0.5, y1: 0.75, x2: 0.5, y2: 0.25, durationMs: 300, steps: 20 }, { op: "long_press", x: 0.25, y: 0.25, holdMs: 900 }]);
    const before = hub.calls.length;
    const bad = await call("steps", { steps: [{ op: "system", action: "home" }, { op: "tap", x: 600, y: 10 }] });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toBe("bad_request: step 2 (tap): point (600, 10) is outside the 512×1024 px view. Nothing was run.");
    expect(hub.calls.length).toBe(before);
  });

  it("refuses more than 10 steps, and expect timeouts plus waits over 60 s", async () => {
    const { call, hub } = setup();
    const many = await call("steps", { steps: Array.from({ length: 11 }, () => ({ op: "key", key: "TAB" })) });
    expect(many.isError).toBe(true);
    expect(text(many)).toMatch(/^schema: /);
    const slow = await call("steps", { steps: [{ op: "expect", text: "A", timeoutMs: 40000 }, { op: "wait", ms: 25000 }] });
    expect(text(slow)).toMatch(/^bad_request: the expect timeouts and waits add up to 65 s/);
    expect(hub.calls).toEqual([]);
  });

  it("a cancelled run starts no further step", async () => {
    const ctl = new AbortController();
    const { call, hub } = android({ signal: ctl.signal });
    hub.onCommand = () => void ctl.abort();
    const r = await call("steps", { steps: [{ op: "key", key: "TAB" }, { op: "key", key: "TAB" }, { op: "key", key: "TAB" }] });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe("Steps: 1 ok · 2 cancelled: the run was stopped · 3 not run\ncancelled: the run was stopped; nothing more was sent.");
    expect(hub.commands).toHaveLength(1);
  });

  it("starts no step once the deadline is near", async () => {
    const { call, hub } = setup([{ w: 512, h: 1024 }], agentRun, 20_000);
    hub.onCommand = () => {
      const until = Date.now() + 6000;
      // Pretend the bridge took 6 s: move the clock instead of waiting.
      vi.setSystemTime(until);
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const r = await call("steps", { steps: [{ op: "key", key: "TAB" }, { op: "key", key: "TAB" }] });
      expect(text(r)).toContain("2 timeout: out of time for this steps call");
      expect(hub.commands).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("an offline Clicker that never comes back ends the steps with the give-up message", async () => {
    const { call, hub, state } = setup([{ w: 512, h: 1024 }]);
    await call("screen");
    hub.onCommand = () => new HubError("bridge_offline", "gone");
    const r = await call("steps", { steps: [{ op: "key", key: "TAB" }, { op: "key", key: "TAB" }] });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^Steps: 1 failed · 2 not run\nbridge_offline: the Phonepilot Keyboard did not reconnect/);
    expect(text(r)).toContain("The Phonepilot Keyboard is offline");
    expect(state.offline?.code).toBe("bridge_offline");
  });

  it("needs_clicker stops the steps at once: later steps are not sent", async () => {
    const { call, hub, slept, state } = setup([{ w: 512, h: 1024 }]);
    await call("screen");
    hub.onCommand = () => new HubError("needs_clicker");
    const r = await call("steps", { steps: [{ op: "key", key: "TAB" }, { op: "key", key: "TAB" }] });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^Steps: 1 failed · 2 not run\nneeds_clicker: /);
    expect(hub.commands).toHaveLength(1);
    expect(slept).toEqual([]);
    expect(state.offline?.code).toBe("needs_clicker");
  });
});

describe("action events: every action the AI takes is posted for the user's timeline", () => {
  function withEvents(frames: ConstructorParameters<typeof FakeHub>[0] = [{ w: 512, h: 1024 }], input: StartAgentRun = agentRun) {
    const events: ActionEvent[] = [];
    const t = setup(frames, input, undefined, { onAction: (ev) => void events.push(ev) });
    return { ...t, events };
  }

  it("tap, long_press and swipe carry normalised coordinates (view px / view size)", async () => {
    const { call, events } = withEvents();
    await call("screen");
    await call("tap", { x: 128, y: 256 });
    await call("long_press", { x: 256, y: 512, holdMs: 1000 });
    await call("swipe", { x1: 256, y1: 768, x2: 256, y2: 256 });
    expect(events).toEqual([
      { type: "action", action: { op: "tap", x: 0.25, y: 0.25 }, ok: true },
      { type: "action", action: { op: "long_press", x: 0.5, y: 0.5, holdMs: 1000 }, ok: true },
      { type: "action", action: { op: "swipe", x1: 0.5, y1: 0.75, x2: 0.5, y2: 0.25, durationMs: 300 }, ok: true },
    ]);
  });

  it("tap_text keeps its text; type_text, press_key, system, run_shortcut and wait_for in the Action shape", async () => {
    const { call, events } = withEvents([{ w: 512, h: 1024, ocr: [box("General")] }]);
    await call("screen");
    await call("tap_text", { text: "General" });
    await call("type_text", { text: "hello" });
    await call("press_key", { key: "ENTER" });
    await call("system", { action: "home" });
    await call("run_shortcut", { name: "Shot" });
    await call("wait_for", { text: "General", timeoutMs: 1000 });
    expect(events.map((e) => e.action)).toEqual([
      { op: "tap_text", text: "General", occurrence: 1, approve: false },
      { op: "type", text: "hello" },
      { op: "key", key: "ENTER", mods: [] },
      { op: "system", action: "home" },
      { op: "run_shortcut", name: "Shot" },
      { op: "expect", text: "General", timeoutMs: 1000, absent: false },
    ]);
    expect(events.every((e) => e.ok)).toBe(true);
  });

  it("a failed action carries ok false, its error code and the detail", async () => {
    const { call, events } = withEvents([{ w: 512, h: 1024, ocr: [box("General")] }]);
    await call("screen");
    await call("tap_text", { text: "Bluetooth" });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "action", action: { op: "tap_text", text: "Bluetooth" }, ok: false, error: "text_not_found" });
    expect(events[0]!.detail).toBeTruthy();
  });

  it("open_app and save_screenshot say what happened in the detail", async () => {
    const { call, hub, events } = withEvents([{}], { ...agentRun, platform: "android" });
    hub.useLaunch([{ label: "WhatsApp", pkg: "com.whatsapp" }]).useTrees([{ w: 1440, h: 3200, fg: "com.whatsapp", a11y: [node("Chats", 0.05, 0.05)] }]);
    hub.useScreenshots("Screenshot_1.png");
    await call("open_app", { name: "WhatsApp" });
    await call("save_screenshot");
    expect(events).toEqual([
      { type: "action", action: { op: "open_app", name: "WhatsApp" }, ok: true, detail: "opened WhatsApp" },
      { type: "action", action: { op: "screenshot" }, ok: true, detail: "saved Screenshot_1.png" },
    ]);
  });

  it("each step of steps is its own event, up to the one that failed; steps not run are not posted", async () => {
    const { call, events } = withEvents([{ w: 512, h: 1024, ocr: [box("General")] }]);
    await call("screen");
    await call("steps", { steps: [{ op: "tap", x: 256, y: 512 }, { op: "tap_text", text: "Nope" }, { op: "type", text: "never" }] });
    expect(events.map((e) => [e.action.op, e.ok, e.error])).toEqual([["tap", true, undefined], ["tap_text", false, "text_not_found"]]);
    expect(events[0]!.action).toEqual({ op: "tap", x: 0.5, y: 0.5 });
  });

  it("an action that gave up on an offline Clicker is posted as failed with its code", async () => {
    const { call, hub, events } = withEvents([{ w: 512, h: 1024 }]);
    await call("screen");
    hub.onCommand = () => new HubError("bridge_offline", "gone");
    await call("tap", { x: 10, y: 10 });
    expect(events).toEqual([expect.objectContaining({ action: { op: "tap", x: 10 / 512, y: 10 / 1024 }, ok: false, error: "bridge_offline" })]);
  });

  it("a refused pointer action (no look yet) is not an action and posts nothing", async () => {
    const { call, events } = withEvents();
    await call("tap", { x: 1, y: 1 });
    expect(events).toEqual([]);
  });

  it("a throwing timeline never breaks the action", async () => {
    const t = setup([{ w: 512, h: 1024 }], agentRun, undefined, { onAction: () => { throw new Error("post failed"); } });
    await t.call("screen");
    const r = await t.call("tap", { x: 10, y: 10 });
    expect(r.isError).toBeFalsy();
    expect(t.hub.commands).toHaveLength(1);
  });
});

describe("the person's own actions on the phone", () => {
  // Stamped when the test adds them (not when the file loads), so a slow machine can't stretch "12 s ago".
  const acts = (...a: [number, OwnerAction["cmd"], boolean?][]): OwnerAction[] => {
    const now = Date.now();
    return a.map(([ago, cmd, ok]) => ({ ts: now - ago, cmd, ok: ok ?? true }));
  };

  it("are appended to the next tool result in plain words, in the AI's view px, with how long ago", async () => {
    const { call, state } = setup([{ w: 512, h: 1024 }]);
    await call("screen");
    state.addOwnerActions(acts([12_000, { op: "tap", x: 0.25, y: 0.5, holdMs: 60 }], [9_000, { op: "type", text: "hello", charDelayMs: 25 }],
      [5_000, { op: "consumer", usage: "HOME" }], [3_000, { op: "key", key: "a", mods: ["GUI"] }],
      [2_000, { op: "swipe", x1: 0.5, y1: 0.75, x2: 0.5, y2: 0.25, durationMs: 300, steps: 20 }], [1_000, { op: "long_press", x: 0.5, y: 0.5, holdMs: 800 }, false]));
    const r = await call("screen");
    const last = r.content.at(-1)!;
    expect(last.type).toBe("text");
    const t = (last as { text: string }).text;
    expect(t).toMatch(/^The person is using this phone alongside you, from the website\. Since your last request they did this \(px of the 512×1024 view\):/);
    expect(t).toMatch(/- 1[12] s ago the person tapped at \(128, 512\)/);
    expect(t).toContain('the person typed "hello"');
    expect(t).toContain("the person pressed Home");
    expect(t).toContain("the person pressed Cmd+a");
    expect(t).toContain("the person swiped from (256, 768) to (256, 256)");
    expect(t).toContain("the person long-pressed at (256, 512) (the Phonepilot Keyboard did not do it)");
    expect(t).toContain("look again (layout or screen) before your next tap");
    expect(t).toContain("Build on what they did rather than undoing it");
    // Drained: the next result says nothing more.
    const again = await call("screen");
    expect(text(again)).not.toContain("The person is using this phone");
  });

  it("make the last look stale: pointer tools and tap_text wait for a fresh look, which then is a full layout, not a diff", async () => {
    const { call, hub, state } = setup([{ w: 512, h: 1024, ocr: [box("General")] }]);
    await call("screen");
    state.addOwnerActions(acts([2_000, { op: "tap", x: 0.5, y: 0.5, holdMs: 60 }]));
    await call("system", { action: "home" });
    expect(state.observation).toBeUndefined();
    expect(state.prevLayout).toBeUndefined();
    const sent = hub.commands.length;
    for (const [name, args] of [["tap", { x: 1, y: 1 }], ["tap_text", { text: "General" }], ["long_press", { x: 1, y: 1 }],
      ["swipe", { x1: 1, y1: 1, x2: 2, y2: 2 }], ["steps", { steps: [{ op: "tap", x: 1, y: 1 }] }],
      ["steps", { steps: [{ op: "type", text: "x" }, { op: "tap_text", text: "General" }] }]] as const) {
      const r = await call(name, args);
      expect(r.isError, name).toBe(true);
      expect(text(r), name).toContain("the person used the phone after your last look");
    }
    expect(hub.commands).toHaveLength(sent);
    // open_app (or home) first resets the screen, so a steps call that starts there may go on by label.
    expect(text(await call("steps", { steps: [{ op: "system", action: "home" }, { op: "tap_text", text: "General" }] }))).not.toContain("the person used");
    await call("screen");
    expect(state.viewStale).toBe(false);
    expect((await call("tap", { x: 10, y: 10 })).isError).toBeFalsy();
  });

  it("a tool with no owner actions in between is untouched", async () => {
    const { call, state } = setup([{ w: 512, h: 1024 }]);
    await call("screen");
    const r = await call("tap", { x: 10, y: 10 });
    expect(text(r)).not.toContain("The person");
    expect(state.observation).toBeDefined();
  });

  it("finish is not told (the run is over)", async () => {
    const { call, state } = setup([{ w: 512, h: 1024 }]);
    await call("screen");
    state.addOwnerActions(acts([1_000, { op: "consumer", usage: "BACK" }]));
    const r = await call("finish", { outcome: "succeeded", summary: "ok" });
    expect(text(r)).toBe("Recorded. Stop now.");
  });
});

describe("wake_phone and unlock_phone", () => {
  const status = (screen?: "on" | "off" | "locked"): RigStatus => ({ rigId: "rig_01", paused: false, activeRunId: "run_01",
    bridge: { online: true, mode: "abs_mouse", bleConnected: true, lastSeen: 1 },
    phone: { online: true, platform: "ios", screen: { w: 1206, h: 2622 }, lastSeen: 1 },
    phones: [{ id: "ph_1", name: "iPhone", platform: "ios", online: true, active: true, lastSeen: 1, ...(screen ? { screen } : {}) }] });

  it("wake_phone calls the hub's wake with the runId, then answers with a fresh look", async () => {
    const woke: unknown[] = [];
    const { call, hub, notes } = setup([{ w: 512, h: 1024, ocr: [box("Home")] }], agentRun, undefined, {}, (h) => {
      h.wake = async (o) => (woke.push(o), status("on"));
    });
    const r = await call("wake_phone");
    expect(r.isError).toBeFalsy();
    expect(woke).toEqual([{ runId: "run_01" }]);
    expect(text(r)).toContain("wake_phone done: the phone reports its screen on.");
    expect(images(r)).toHaveLength(1);
    expect(hub.calls.some((c) => c.kind === "frame")).toBe(true);
    expect(notes[0]).toContain("Waking the phone");
  });

  it("a wake that leaves the phone locked points at unlock_phone; unlock_phone calls the hub's unlock", async () => {
    const unlocked: unknown[] = [];
    const { call } = setup([{ w: 512, h: 1024 }], agentRun, undefined, {}, (h) => {
      h.wake = async () => status("locked");
      h.unlock = async (o) => (unlocked.push(o), status("on"));
    });
    expect(text(await call("wake_phone"))).toContain("It is still locked: if a code prompt is on view, call unlock_phone.");
    const r = await call("unlock_phone");
    expect(r.isError).toBeFalsy();
    expect(unlocked).toEqual([{ runId: "run_01" }]);
    expect(text(r)).toContain("unlock_phone done: the phone reports its screen on.");
  });

  it("phone_locked says the code failed or none is saved, and never to type one", async () => {
    const { call } = setup([{ w: 512, h: 1024 }], agentRun, undefined, {}, (h) => {
      h.unlock = async () => { throw new HubError("phone_locked", "no unlock code saved for this phone"); };
    });
    const r = await call("unlock_phone");
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^phone_locked: /);
    expect(text(r)).toContain("no unlock code is saved for this phone");
    expect(text(r)).toContain("do not try to type or guess one");
  });

  it("needs_clicker during a wake ends the run like any other tool", async () => {
    const ended: string[] = [];
    const { call, state } = setup([{ w: 512, h: 1024 }], agentRun, undefined, { endRun: (t) => void ended.push(t) }, (h) => {
      h.wake = async () => { throw new HubError("needs_clicker", "no Clicker"); };
    });
    const r = await call("wake_phone");
    expect(r.isError).toBe(true);
    expect(ended).toHaveLength(1);
    expect(state.offline?.code).toBe("needs_clicker");
  });

  it("phone_offline from a wake says what the phone needs", async () => {
    const { call } = setup([{ w: 512, h: 1024 }], agentRun, undefined, {}, (h) => {
      h.wake = async () => { throw new HubError("phone_offline", "PhoneBridge did not connect"); };
    });
    const r = await call("wake_phone");
    expect(text(r)).toMatch(/^phone_offline: /);
    expect(text(r)).toContain("needs the Phonepilot app running and connected");
  });

  it("a hub without the routes says so instead of failing oddly", async () => {
    const { call } = setup();
    expect(text(await call("wake_phone"))).toMatch(/^unsupported_on_platform: /);
    expect(text(await call("unlock_phone"))).toMatch(/^unsupported_on_platform: /);
  });

  it("deadlines fit a bring-up of up to a minute", () => {
    expect(WAKE_DEADLINE_MS).toBeGreaterThanOrEqual(100_000);
    expect(UNLOCK_DEADLINE_MS).toBeGreaterThanOrEqual(60_000);
  });
});

describe("a phone still offline after the retries is woken once before giving up", () => {
  const offline = () => new HubError("phone_offline", "no frame within 5300 ms");

  it("wake, then one more try that gets through", async () => {
    let woke = 0;
    const { call, notes, state } = setup([offline(), offline(), offline(), offline(), offline(), offline(), { w: 512, h: 1024 }], agentRun, undefined, {},
      (h) => { h.wake = async () => (woke++, status()); });
    const r = await call("screen");
    expect(r.isError).toBeFalsy();
    expect(woke).toBe(1);
    expect(notes).toContain("The phone is still offline; trying to wake it.");
    expect(text(r)).toMatch(/^The phone was reconnecting \(phone_offline\) and came back after it was woken after 44 s\./);
    expect(state.offline).toBeUndefined();
  });

  it("a wake that fails is reported, and then the run gives up as before", async () => {
    let woke = 0;
    const { call, state } = setup([offline()], agentRun, undefined, {}, (h) => {
      h.wake = async () => { woke++; throw new HubError("phone_offline", "bring-up failed"); };
    });
    const r = await call("screen");
    expect(r.isError).toBe(true);
    expect(woke).toBe(1);
    expect(text(r)).toContain("Waking it failed too: phone_offline: bring-up failed.");
    expect(text(r)).toContain('call finish with outcome "failed"');
    expect(state.offline?.code).toBe("phone_offline");
  });

  it("bridge_offline is not a reason to wake the phone", async () => {
    let woke = 0;
    const { call, hub } = setup([{ w: 512, h: 1024 }], agentRun, undefined, {}, (h) => { h.wake = async () => (woke++, status()); });
    await call("screen");
    hub.onCommand = () => new HubError("bridge_offline", "gone");
    await call("tap", { x: 10, y: 10 });
    expect(woke).toBe(0);
  });

  function status(): RigStatus {
    return { rigId: "rig_01", paused: false, activeRunId: null, bridge: { online: true, bleConnected: true, lastSeen: 1 }, phone: { online: true, lastSeen: 1 } };
  }
});

describe("tool deadlines and the hub calls they contain", () => {
  it("every deadline stays above the longest hub call inside it, a wake on the hub included", () => {
    expect(LONGEST_HUB_WAIT_MS).toBe(waitHttpTimeoutMs({ timeoutMs: 60_000, maxSettleMs: 5000 }));
    expect(LONGEST_HUB_WAIT_MS).toBe(160_000);
    expect(TOOL_DEADLINE_MS).toBeGreaterThan(LONGEST_HUB_WAIT_MS);
    expect(STEPS_DEADLINE_MS).toBeGreaterThan(LONGEST_HUB_WAIT_MS);
    expect(WAKE_DEADLINE_MS).toBeGreaterThan(Math.max(WAKE_HTTP_TIMEOUT_MS, TASK_HTTP_TIMEOUT_MS));
    expect(UNLOCK_DEADLINE_MS).toBeGreaterThan(Math.max(UNLOCK_HTTP_TIMEOUT_MS, TASK_HTTP_TIMEOUT_MS));
    expect(MCP_TIMEOUT_MS).toBeGreaterThan(Math.max(TOOL_DEADLINE_MS, STEPS_DEADLINE_MS, WAKE_DEADLINE_MS, UNLOCK_DEADLINE_MS));
  });
});
