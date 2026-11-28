import { type ApprovalState, HubError, type Recipe, type RecipeDraft, type RigStatus, type RunEvent, type RunStatus, Recipe as RecipeSchema } from "@phonepilot/contracts";
import { box, FakeHub } from "@phonepilot/core/testing";
import { describe, expect, it } from "vitest";
import { type RecipeRunDeps, type RepairRequest, runRecipe, type StepLike } from "../../src/recipes/RecipeRunWorkflow.js";
import { approvalsRequired } from "../../src/recipes/runs.js";

function recipe(draft: Partial<RecipeDraft> & Pick<RecipeDraft, "steps">): Recipe {
  return RecipeSchema.parse({ id: "rcp1", version: 2, name: "SMS myself", platform: "android", params: {}, ...draft });
}

const status = (mode: "touch" | "abs_mouse" | "rel_mouse" = "touch"): RigStatus => ({ rigId: "rig1", paused: false, activeRunId: "run1",
  bridge: { online: true, mode, bleConnected: true, lastSeen: 1 }, phone: { online: true, platform: "android", lastSeen: 1 } });

/** `requireApprovals` mirrors REQUIRE_APPROVALS; production default is off. */
function harness(r: Recipe, opts: { hub?: FakeHub; approvals?: ApprovalState[]; statusError?: Error; requireApprovals?: boolean } = {}) {
  const hub = opts.hub ?? new FakeHub();
  const events: RunEvent[] = [];
  const runStatus: { status: RunStatus; summary?: string }[] = [];
  const approvals: { summary: string; frameKey: string | null }[] = [];
  const repairs: RepairRequest[] = [];
  const steps: { name: string; config: unknown }[] = [];
  const released: string[] = [];
  const answers = [...(opts.approvals ?? [])];
  const deps: RecipeRunDeps = {
    hub,
    requireApprovals: opts.requireApprovals ?? false,
    status: async () => { if (opts.statusError) throw opts.statusError; return status(); },
    emit: async (ev) => { events.push(ev); },
    loadRecipe: async (id, v) => { expect([id, v]).toEqual([r.id, r.version]); return r; },
    setRunStatus: async (s, summary) => { runStatus.push({ status: s, ...(summary !== undefined ? { summary } : {}) }); },
    createApproval: async (summary, frameKey) => { approvals.push({ summary, frameKey }); return "apr1"; },
    waitApproval: async (id, waitMs) => { expect(id).toBe("apr1"); expect(waitMs).toBeGreaterThan(0); return answers.shift() ?? "pending"; },
    releaseRun: async () => { released.push(steps.at(-1)?.name ?? "?"); },
    startRepair: async (req) => { repairs.push(req); return "run2"; },
    sleep: async () => {},
  };
  const step: StepLike = {
    async do<T>(name: string, config: unknown, fn: () => Promise<T>): Promise<T> {
      expect(steps.map((s) => s.name), `step name ${name} reused`).not.toContain(name);
      steps.push({ name, config });
      // Workflows persist step results as JSON; make sure ours survive that.
      return JSON.parse(JSON.stringify((await fn()) ?? null)) as T;
    },
  };
  const params = { runId: "run1", rigId: "rig1", recipeId: r.id, version: r.version, params: { text: "hi there" } };
  return { hub, events, runStatus, approvals, repairs, steps, released, deps, step, run: () => runRecipe(params, deps, step) };
}

const smsSteps: RecipeDraft["steps"] = [
  { op: "open_app", name: "Messages" },
  { op: "expect", text: "Start chat", timeoutMs: 8000, absent: false },
  { op: "type", text: "{{text}}" },
  { op: "tap_text", text: "Send", occurrence: 1, approve: false },
];

describe("runRecipe", () => {
  it("workflow runs every step via performAction and emits recipe_step events", async () => {
    // One frame serves every step: the app drawer's search box, the "Messages" result below it, then the chat screen.
    const ocr = [box("Search apps", 0.08, 0.05, 0.84, 0.03), box("Messages", 0.4, 0.12), box("Start chat"), box("Send", 0.8, 0.9, 0.1, 0.04)];
    const h = harness(recipe({ steps: smsSteps, params: { text: { secret: false } } }), { hub: new FakeHub([{ ocr }]) });
    expect(await h.run()).toMatchObject({ outcome: "succeeded" });

    // open_app on Android: HOME, swipe to the drawer, tap Search apps, type, tap the result; then type and tap Send.
    expect(h.hub.commands.map((c) => c.op)).toEqual(["consumer", "swipe", "tap", "type", "tap", "type", "tap"]);
    expect(h.hub.commands[5]).toMatchObject({ op: "type", text: "hi there" });
    expect(h.hub.calls.filter((c) => c.kind === "cmd").every((c) => c.kind === "cmd" && c.runId === "run1")).toBe(true);

    const stepEvents = h.events.filter((e) => e.type === "recipe_step");
    expect(stepEvents).toEqual([0, 1, 2, 3].map((index) => ({ type: "recipe_step", index, ok: true })));
    expect(h.events.filter((e) => e.type === "action")).toHaveLength(4);
    expect(h.events[0]).toEqual({ type: "status", status: "running" });
    expect(h.events.at(-1)).toMatchObject({ type: "done", outcome: "succeeded" });
    expect(h.runStatus.map((s) => s.status)).toEqual(["running", "succeeded"]);

    const actionSteps = h.steps.filter((s) => /^s\d+$/.test(s.name));
    expect(actionSteps.map((s) => s.name)).toEqual(["s0", "s1", "s2", "s3"]);
    for (const s of actionSteps) expect(s.config).toMatchObject({ retries: { limit: 0 } });
    expect(h.repairs).toEqual([]);
    expect(h.released).toEqual(["finish"]);
  });

  it("approvals off (default): an approve:true step just runs, with no approval and no waiting", async () => {
    const steps: RecipeDraft["steps"] = [{ op: "tap_text", text: "Send", occurrence: 1, approve: true }];
    const h = harness(recipe({ steps }), { hub: new FakeHub([{ ocr: [box("Send")] }]), approvals: ["denied"] });
    expect(await h.run()).toMatchObject({ outcome: "succeeded" });
    expect(h.approvals).toEqual([]);
    expect(h.hub.commands.map((c) => c.op)).toEqual(["tap"]);
    expect(h.steps.map((s) => s.name)).toEqual(["start", "s0", "finish"]);
    expect(h.events.flatMap((e) => (e.type === "status" ? [e.status] : []))).toEqual(["running"]);
    expect(h.runStatus.map((s) => s.status)).toEqual(["running", "succeeded"]);
  });

  it("REQUIRE_APPROVALS=1 turns approvals on; anything else leaves them off", () => {
    expect(approvalsRequired({ REQUIRE_APPROVALS: "1" })).toBe(true);
    expect(approvalsRequired({ REQUIRE_APPROVALS: " 1 " })).toBe(true);
    for (const v of [undefined, "", "0", "false", "yes"]) expect(approvalsRequired({ REQUIRE_APPROVALS: v }), String(v)).toBe(false);
    expect(approvalsRequired({})).toBe(false);
  });

  it("approvals on: step with approve:true creates an approval and waits; denied → run failed with approval_denied", async () => {
    const steps: RecipeDraft["steps"] = [{ op: "tap_text", text: "Send", occurrence: 1, approve: true }];
    const h = harness(recipe({ steps }), { hub: new FakeHub([{ ocr: [box("Send")] }]), approvals: ["pending", "pending", "denied"], requireApprovals: true });
    expect(await h.run()).toMatchObject({ outcome: "failed" });

    expect(h.approvals).toHaveLength(1);
    expect(h.approvals[0]!.summary).toContain("Send");
    expect(h.approvals[0]!.frameKey).toMatch(/^fake\//);
    expect(h.hub.commands).toEqual([]);
    expect(h.events).toContainEqual({ type: "status", status: "waiting_approval" });
    expect(h.events).toContainEqual({ type: "recipe_step", index: 0, ok: false, error: "approval_denied" });
    expect(h.events.at(-1)).toMatchObject({ type: "done", outcome: "failed" });
    expect(h.runStatus.at(-1)).toMatchObject({ status: "failed" });
    expect(h.runStatus.at(-1)!.summary).toContain("declined");
    expect(h.repairs).toEqual([]);
  });

  it("approvals on: an approved approval lets the step run, then status returns to running", async () => {
    const steps: RecipeDraft["steps"] = [{ op: "tap_text", text: "Send", occurrence: 1, approve: true }];
    const h = harness(recipe({ steps }), { hub: new FakeHub([{ ocr: [box("Send")] }]), approvals: ["approved"], requireApprovals: true });
    expect(await h.run()).toMatchObject({ outcome: "succeeded" });
    expect(h.hub.commands.map((c) => c.op)).toEqual(["tap"]);
    const statuses = h.events.flatMap((e) => (e.type === "status" ? [e.status] : []));
    expect(statuses).toEqual(["running", "waiting_approval", "running"]);
    expect(h.runStatus.map((s) => s.status)).toEqual(["running", "waiting_approval", "running", "succeeded"]);
  });

  it("approvals on: an approval still pending after the TTL counts as denied", async () => {
    const steps: RecipeDraft["steps"] = [{ op: "tap_text", text: "Send", occurrence: 1, approve: true }];
    const h = harness(recipe({ steps }), { hub: new FakeHub([{ ocr: [box("Send")] }]), requireApprovals: true }); // always pending
    expect(await h.run()).toMatchObject({ outcome: "failed" });
    expect(h.events).toContainEqual({ type: "recipe_step", index: 0, ok: false, error: "approval_denied" });
    expect(h.steps.filter((s) => s.name.startsWith("a0-wait")).length).toBeLessThan(40);
  });

  it("failed expect at index 3 → run failed and startAgentRun called with kind 'repair', failedIndex 3", async () => {
    const steps: RecipeDraft["steps"] = [
      { op: "wait", ms: 10 }, { op: "wait", ms: 10 }, { op: "wait", ms: 10 },
      { op: "expect", text: "Nope", timeoutMs: 0, absent: false },
      { op: "wait", ms: 10 },
    ];
    const h = harness(recipe({ steps }), { hub: new FakeHub([{ ocr: [box("Inbox")] }]) });
    const out = await h.run();
    expect(out).toMatchObject({ outcome: "failed" });
    expect(h.events).toContainEqual({ type: "recipe_step", index: 3, ok: false, error: "expect_timeout" });
    expect(h.events.filter((e) => e.type === "recipe_step")).toHaveLength(4); // step 4 never ran
    expect(h.repairs).toHaveLength(1);
    expect(h.repairs[0]).toMatchObject({ failedIndex: 3, error: "expect_timeout", recipe: { id: "rcp1", version: 2 }, params: { text: "hi there" } });
    expect(out.summary).toContain("fixing the routine");
    // The recipe run is closed before the repair run starts (one run per rig).
    const failedAt = h.steps.findIndex((s) => s.name === "finish");
    const repairAt = h.steps.findIndex((s) => s.name === "repair");
    expect(failedAt).toBeGreaterThanOrEqual(0);
    expect(repairAt).toBeGreaterThan(failedAt);
    expect(h.released).toEqual(["finish"]);
  });

  it("a repair that can't start because the local runner is offline says so in the recipe run summary", async () => {
    const h = harness(recipe({ steps: [{ op: "expect", text: "Nope", timeoutMs: 0, absent: false }] }), { hub: new FakeHub([{ ocr: [box("Inbox")] }]) });
    h.deps.startRepair = async () => { throw new HubError("runner_offline", "no local agent runner is connected; start it on your Mac"); };
    const out = await h.run();
    expect(out).toMatchObject({ outcome: "failed" });
    expect(out.repairRunId).toBeUndefined();
    expect(out.summary).toContain("The AI couldn't start fixing it: The AI isn't running on your computer. Start the AI on your Mac, then try again.");
  });

  it("a repair skipped because the rig is busy just says it could not start", async () => {
    const h = harness(recipe({ steps: [{ op: "expect", text: "Nope", timeoutMs: 0, absent: false }] }), { hub: new FakeHub([{ ocr: [box("Inbox")] }]) });
    h.deps.startRepair = async () => null;
    const out = await h.run();
    expect(out.summary).toMatch(/The AI couldn't start fixing it\.$/);
  });

  it("phone_offline fails the run without a repair", async () => {
    const steps: RecipeDraft["steps"] = [{ op: "tap_text", text: "Send", occurrence: 1, approve: false }];
    const h = harness(recipe({ steps }), { hub: new FakeHub([new HubError("phone_offline", "gone")]) });
    expect(await h.run()).toMatchObject({ outcome: "failed" });
    expect(h.events).toContainEqual({ type: "recipe_step", index: 0, ok: false, error: "phone_offline" });
    expect(h.repairs).toEqual([]);
  });

  it("an infrastructure error fails the run instead of leaving it queued", async () => {
    const h = harness(recipe({ steps: [{ op: "wait", ms: 1 }] }), { statusError: new Error("internal: hub down") });
    expect(await h.run()).toMatchObject({ outcome: "failed" });
    expect(h.runStatus.at(-1)).toMatchObject({ status: "failed" });
    expect(h.runStatus.at(-1)!.summary).toContain("hub down");
    expect(h.events.at(-1)).toMatchObject({ type: "done", outcome: "failed" });
    expect(h.released).toEqual(["fail"]);
  });

  it("a dead event path still closes the run and frees the rig", async () => {
    const h = harness(recipe({ steps: [{ op: "wait", ms: 1 }] }));
    h.deps.emit = async () => { throw new Error("internal: events down"); };
    expect(await h.run()).toMatchObject({ outcome: "failed" });
    expect(h.runStatus.at(-1)).toMatchObject({ status: "failed" });
    expect(h.released).toEqual(["fail"]);
  });

  it("landscape frame seen by a step blocks later pointer steps (lastFrame carried across steps)", async () => {
    const steps: RecipeDraft["steps"] = [
      { op: "expect", text: "Video", timeoutMs: 0, absent: false },
      { op: "tap", x: 0.5, y: 0.5 },
    ];
    const h = harness(recipe({ steps }), { hub: new FakeHub([{ w: 2340, h: 1080, ocr: [box("Video")] }]) });
    expect(await h.run()).toMatchObject({ outcome: "failed" });
    expect(h.events).toContainEqual({ type: "recipe_step", index: 1, ok: false, error: "landscape_unsupported" });
    expect(h.hub.commands).toEqual([]);
  });
});
