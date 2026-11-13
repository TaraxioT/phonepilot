import { HubError, type SaveRecipeRequest, type StartAgentRun } from "@esp-auto/contracts";
import { box, FakeHub, node, virtualSleep } from "@esp-auto/core/testing";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { RunState } from "../src/tools/state.js";
import type { CallToolResult } from "../src/tools/result.js";
import { buildPhoneTools, type ToolContext } from "../src/tools/phoneServer.js";

const agentRun: StartAgentRun = { runId: "run_01", rigId: "rig_01", kind: "agent", prompt: "Open Settings", platform: "ios" };

function setup(frames: ConstructorParameters<typeof FakeHub>[0] = [{ w: 512, h: 1024 }], input: StartAgentRun = agentRun,
  deadlineMs?: number) {
  const hub = new FakeHub(frames);
  const saved: SaveRecipeRequest[] = [];
  const state = new RunState();
  const clock = virtualSleep();
  const notes: string[] = [];
  const ctx: ToolContext = {
    input, hub, state, pointerMode: "abs_mouse", sleep: clock.sleep, notify: async (t) => void notes.push(t),
    ...(deadlineMs ? { deadlineMs: () => deadlineMs } : {}),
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
      "save_screenshot", "screen", "swipe", "system", "tap", "tap_text", "type_text", "wait_for"].sort());
    expect(tools.get("screen")!.annotations?.readOnlyHint).toBe(true);
    expect(tools.get("layout")!.annotations?.readOnlyHint).toBe(true);
  });

  it("screen returns image + OCR text with pixel boxes", async () => {
    const { call, hub, state } = setup([{ w: 500, h: 1000, ocr: [box("Settings", 0.1, 0.2, 0.2, 0.04)] }]);
    const r = await call("screen");
    expect(r.isError).toBeFalsy();
    expect(images(r)).toEqual([{ type: "image", data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64"), mimeType: "image/jpeg" }]);
    expect(text(r)).toContain("500×1000");
    expect(text(r)).toMatch(/"Settings" x=50 y=200 w=100 h=40/);
    expect(hub.calls[0]).toMatchObject({ kind: "frame", opts: { ocr: true, runId: "run_01" } });
    expect(state.lastFrame?.w).toBe(500);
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

  it("after a successful action returns a fresh small screenshot, and later pixels refer to it", async () => {
    const { call, hub } = setup([{ w: 1000, h: 2000 }, { w: 384, h: 768 }]);
    await call("screen");
    const r = await call("tap", { x: 500, y: 1000 });
    expect(images(r)).toHaveLength(1);
    expect(text(r)).toContain("384×768");
    expect(hub.calls.at(-1)).toMatchObject({ kind: "frame", opts: { maxSide: 768 } });
    await call("tap", { x: 192, y: 384 });
    expect(hub.commands[1]).toMatchObject({ op: "tap", x: 0.5, y: 0.5 });
  });

  it("swipe and long_press convert both points", async () => {
    const { call, hub } = setup([{ w: 400, h: 800 }]);
    await call("screen");
    await call("swipe", { x1: 200, y1: 600, x2: 200, y2: 200, durationMs: 400 });
    await call("long_press", { x: 100, y: 200, holdMs: 1000 });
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
    const r = await call("finish", { outcome: "failed", summary: "Settings app is missing" });
    expect(r.isError).toBeFalsy();
    expect(state.finish).toEqual({ outcome: "failed", summary: "Settings app is missing" });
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

  it("an action that fails with bridge_offline is sent again once the bridge is back", async () => {
    const { call, hub, slept, notes } = setup([{ w: 512, h: 1024 }]);
    await call("screen");
    let n = 0;
    hub.onCommand = () => (n++ === 0 ? offline("bridge_offline") : undefined);
    const r = await call("tap", { x: 100, y: 200 });
    expect(r.isError).toBeFalsy();
    expect(hub.commands.filter((c) => c.op === "tap")).toHaveLength(2);
    expect(slept).toContain(2000);
    expect(notes).toEqual(["The bridge is reconnecting (bridge_offline); trying again in 2 s."]);
    expect(text(r)).toContain("The bridge was reconnecting (bridge_offline) and came back after 2 s.");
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

  it("layout returns the full list as text, no image, and sets the pixel space to the tree's screen", async () => {
    const { call, hub, state } = android([tree()]);
    const r = await call("layout");
    expect(r.isError).toBeFalsy();
    expect(images(r)).toHaveLength(0);
    expect(text(r)).toContain("Foreground app: com.whatsapp");
    expect(text(r)).toContain("Pixel coordinates for tap, long_press and swipe now refer to this 1000×2000 screen.");
    expect(text(r)).toContain('4. "Message" (EditText, clickable, editable) at 0.400,0.925 = px 400,1850');
    expect(text(r)).toContain("call screen when you need to see pixels".replace("call", "Call"));
    expect(hub.calls).toEqual([{ kind: "tree", opts: { quietMs: 150, runId: "run_01" } }]);
    expect(state.space).toEqual({ w: 1000, h: 2000, source: "tree" });
    await call("tap", { x: 500, y: 1000 });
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
    expect(text(r)).toContain("now refer to this 1000×2000 screen");
    expect(text(r)).toContain("Layout changes since the last look (+ added, - removed, ~ changed; px centres; 4 unchanged nodes not repeated):\n"
      + '~ "Message" → "hello" (EditText, clickable, editable) at px 400,1850');
  });

  it("a new app, or many changes, sends the full list again", async () => {
    const other = [node("Inbox", 0.1, 0.1), node("Sent", 0.1, 0.2), node("Drafts", 0.1, 0.3), node("Spam", 0.1, 0.4)];
    const { call } = android([tree(), { ...tree(other), fg: "com.google.android.gm" }, { ...tree(chat), fg: "com.google.android.gm" }]);
    await call("layout");
    const r = await call("system", { action: "home" });
    expect(text(r)).toContain('Layout (accessibility tree; exact text; centre as normalised x,y = screen px):\n1. "Inbox"');
    const r2 = await call("system", { action: "back" });
    expect(text(r2)).toContain("Layout (accessibility tree");
    expect(text(r2)).not.toContain("Layout changes");
  });

  it("nothing changed → says so in one line", async () => {
    const { call } = android([tree()]);
    await call("layout");
    expect(text(await call("press_key", { key: "ENTER" }))).toContain("Layout unchanged since the last look (5 nodes).");
  });

  it("a thin tree gets a screenshot too, and later pixels refer to the image", async () => {
    const { call, hub, state } = android([tree([node("Play", 0.4, 0.5)])], [{ w: 500, h: 1000, ocr: [box("Play", 0.4, 0.5)] }]);
    await call("layout");
    const r = await call("tap", { x: 500, y: 1000 });
    expect(images(r)).toHaveLength(1);
    expect(text(r)).toContain("The layout has only 1 labelled node, so a screenshot is attached.");
    expect(text(r)).toContain("Pixel coordinates for tap, long_press and swipe now refer to this 500×1000 image.");
    expect(hub.calls.at(-1)).toMatchObject({ kind: "frame", opts: { maxSide: 768, quietMs: 150 } });
    expect(state.space).toEqual({ w: 500, h: 1000, source: "image" });
  });

  it("an unsettled rich tree is still text, with a note", async () => {
    const { call } = android([tree(chat, { settled: false })]);
    await call("layout");
    const r = await call("swipe", { x1: 500, y1: 1500, x2: 500, y2: 500 });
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
    expect(text(w)).toContain('+ "Delivered" (TextView) at px 600,1240');
  });

  it("pixels outside the tree's screen are rejected with the space named", async () => {
    const { call } = android([tree()]);
    await call("layout");
    const r = await call("tap", { x: 1200, y: 10 });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("outside the last screen (from the last layout) (1000×2000 px)");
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

  it("on iOS points at a Take Screenshot Shortcut, else finish and ask the user", async () => {
    const { call } = setup();
    const r = await call("save_screenshot");
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^unsupported_on_platform: /);
    expect(text(r)).toContain('"Take Screenshot"');
    expect(text(r)).toContain("run_shortcut");
  });

  it("an Android phone that cannot save says not to work around it", async () => {
    const { call, hub } = setup([{}], { ...agentRun, platform: "android" });
    hub.useScreenshots(new HubError("unsupported_on_platform", "phone app has no saveImage"));
    const r = await call("save_screenshot");
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Do not work around it");
  });
});
