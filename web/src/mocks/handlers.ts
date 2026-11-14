// MSW handlers for every /api route the UI uses. Request bodies are parsed with contract schemas; responses are
// built from contracts/fixtures (via db.ts) and parsed before they leave, so a shape drift fails loudly here.
import {
  AddPhoneRequest,
  AddPhoneResponse,
  type ApiError,
  CreateRigRequest,
  CreateRigResponse,
  type HubErrorCode,
  type Platform,
  HUB_ERROR_STATUS,
  RecipeDraft,
  RecipeListResponse,
  RecipeSummary,
  RecipeVersion,
  RigListResponse,
  RigStatus,
  type RunEvent,
  RunDetail,
  RunListResponse,
  RunnerStatus,
  RunRecipeRequest,
  SaveRecipeResponse,
  ScheduleRequest,
  SetActivePhoneRequest,
  SnapshotResponse,
  StartRunRequest,
  StartRunResponse,
  type StoredRunEvent,
  UiMessage,
  WebhookTokenResponse,
} from "@esp-auto/contracts";
import snapshotFixture from "@esp-auto/contracts/fixtures/SnapshotResponse.default.json";
import { http, HttpResponse } from "msw/http";
import { ws } from "msw/ws";
import type { z } from "zod";
import { type MockDb, appendEvent, createMockDb, FIXTURE_FRAME_KEY, newRigStatus, nextId } from "./db";

export const rigSocket = ws.link(/\/api\/rigs\/[^/]+\/ws$/);

const json = <S extends z.ZodType>(schema: S, body: z.input<S>, status = 200) => HttpResponse.json(schema.parse(body) as object, { status });
const fail = (error: HubErrorCode | "not_found", detail?: string) =>
  HttpResponse.json({ error, ...(detail ? { detail } : {}) } satisfies ApiError, { status: HUB_ERROR_STATUS[error] });

/** 409 conflict (not a HubErrorCode: the hub's own refusals, e.g. removing the active phone). */
const conflict = (detail: string) => HttpResponse.json({ error: "conflict", detail } satisfies ApiError, { status: 409 });

async function body<S extends z.ZodType>(req: Request, schema: S): Promise<z.infer<S> | Response> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("bad_request", "body is not JSON");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return fail("bad_request", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return parsed.data;
}

/** Sends a UiMessage to every UI socket open for one rig. */
export function pushToRig(rigId: string, msg: UiMessage) {
  const text = JSON.stringify(UiMessage.parse(msg));
  for (const client of rigSocket.clients) {
    if (decodeURIComponent(client.url.pathname.split("/")[3] ?? "") === rigId) client.send(text);
  }
}
const statusMsg = (status: RigStatus): UiMessage => ({ t: "status", status });
const eventMsg = (event: StoredRunEvent): UiMessage => ({ t: "event", event });

export type HandlerOptions = {
  /** Frame image served for every frameKey (a URL the browser can load). Tests leave it unset. */
  frameImageUrl?: string;
  /** Plays a short scripted run after POST /api/runs (dev only). */
  live?: boolean;
};

export function createHandlers(db: MockDb = createMockDb(), opts: HandlerOptions = {}) {
  const rig = (id: string) => db.rigs.find((r) => r.id === id);
  const broadcastStatus = (id: string) => {
    const r = rig(id);
    if (r) pushToRig(id, statusMsg(r.status));
  };
  const emit = (rigId: string, runId: string, event: RunEvent) => {
    const run = db.runs.find((x) => x.id === runId);
    if (run && event.type === "status") run.status = event.status;
    pushToRig(rigId, eventMsg(appendEvent(db, runId, event)));
  };
  /** Ends a run the way the hub does: row first, rig freed, then the done event and the new status. */
  const finish = (runId: string, outcome: "succeeded" | "failed", text: string) => {
    const run = db.runs.find((x) => x.id === runId);
    if (!run || run.endedAt) return;
    Object.assign(run, { status: outcome, summary: text, endedAt: db.now() });
    const r = rig(run.rigId);
    if (r && r.status.activeRunId === runId) r.status = { ...r.status, activeRunId: null };
    emit(run.rigId, runId, { type: "done", outcome, summary: text });
    broadcastStatus(run.rigId);
  };
  const summary = (id: string) => db.recipes.find((r) => r.recipe.id === id);

  return [
    rigSocket.addEventListener("connection", ({ client }) => {
      const id = decodeURIComponent(client.url.pathname.split("/")[3] ?? "");
      const r = rig(id);
      if (r) client.send(JSON.stringify(UiMessage.parse(statusMsg(r.status))));
    }),

    // ── Rigs ──
    http.get("/api/rigs", () => json(RigListResponse, { rigs: db.rigs })),
    http.post("/api/rigs", async ({ request }) => {
      const b = await body(request, CreateRigRequest);
      if (b instanceof Response) return b;
      const rigId = nextId(db, "rig");
      // One-click Add phone sends {}: the hub names it "Phone N" and assumes Android until the phone says hello.
      const platform = b.platform ?? "android";
      const name = b.name ?? `Phone ${db.rigs.length + 1}`;
      const status = { ...newRigStatus(rigId, platform, false), phones: [{ id: nextId(db, "ph"), name, platform, online: false, active: true, lastSeen: null }] };
      db.rigs.push({ id: rigId, name, platform, createdAt: db.now(), status });
      const phoneToken = `pt_${crypto.randomUUID().replaceAll("-", "")}`;
      // Dev only: the "phone" scans the code a few seconds later, then its board joins.
      if (opts.live) {
        setTimeout(() => connectMockPhone(db, rigId), 9_000);
        setTimeout(() => connectMockBoard(db, rigId), 14_000);
      }
      return json(CreateRigResponse, {
        rigId, bridgeToken: `bt_${crypto.randomUUID().replaceAll("-", "")}`, phoneToken,
        phonePairingUri: `phonebridge://pair?u=${encodeURIComponent(location.origin)}&r=${rigId}&t=${phoneToken}`,
        pairingLink: `${location.origin}/pair#r=${encodeURIComponent(rigId)}&t=${phoneToken}`,
      });
    }),
    http.post("/api/rigs/:rigId/phones", async ({ request, params }) => {
      const r = rig(String(params.rigId));
      if (!r) return fail("not_found", "rig");
      const b = await body(request, AddPhoneRequest);
      if (b instanceof Response) return b;
      const phones = r.status.phones ?? [];
      const phoneId = nextId(db, "ph");
      // The hub doesn't know the platform until the phone says hello; Android until then.
      r.status = { ...r.status, phones: [...phones, { id: phoneId, name: b.name ?? `Phone ${phones.length + 1}`, platform: "android",
        online: false, active: false, lastSeen: null }] };
      broadcastStatus(r.id);
      const phoneToken = `pt_${crypto.randomUUID().replaceAll("-", "")}`;
      return json(AddPhoneResponse, {
        rigId: r.id, phoneId, phoneToken,
        phonePairingUri: `phonebridge://pair?u=${encodeURIComponent(location.origin)}&r=${r.id}&t=${phoneToken}`,
        pairingLink: `${location.origin}/pair#r=${encodeURIComponent(r.id)}&t=${phoneToken}`,
      });
    }),
    // Same rules as the hub (cloud/src/routes/api.ts): a rig goes only while its board never connected and it has no runs.
    http.delete("/api/rigs/:rigId", ({ params }) => {
      const r = rig(String(params.rigId));
      if (!r) return fail("not_found", "rig");
      if (db.runs.some((x) => x.rigId === r.id)) return conflict("This phone has runs in its history, so it can't be removed.");
      if (r.status.bridge.online || r.status.bridge.lastSeen !== null) {
        return conflict("A board has connected to this phone, so it can't be removed here. Remove phones from the board instead.");
      }
      db.rigs = db.rigs.filter((x) => x.id !== r.id);
      return new HttpResponse(null, { status: 204 });
    }),
    http.delete("/api/rigs/:rigId/phones/:phoneId", ({ params }) => {
      const r = rig(String(params.rigId));
      if (!r) return fail("not_found", "rig");
      const phones = r.status.phones ?? [];
      const phone = phones.find((p) => p.id === String(params.phoneId));
      if (!phone) return fail("not_found", "phone");
      if (phone.active) return conflict(`${phone.name} has the board. Switch the board to another phone first, then remove it.`);
      if (phones.length <= 1) return conflict(`${phone.name} is this board's only phone.`);
      r.status = { ...r.status, phones: phones.filter((p) => p.id !== phone.id) };
      broadcastStatus(r.id);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post("/api/rigs/:rigId/active-phone", async ({ request, params }) => {
      const r = rig(String(params.rigId));
      if (!r) return fail("not_found", "rig");
      const b = await body(request, SetActivePhoneRequest);
      if (b instanceof Response) return b;
      const target = r.status.phones?.find((p) => p.id === b.phoneId);
      if (!target) return fail("not_found", "phone");
      if (r.status.activeRunId) return fail("busy", `run ${r.status.activeRunId} is active`);
      // The board restarts in the target's mode under that mode's Bluetooth name; the rig now speaks for that phone.
      const on = newRigStatus(r.id, target.platform, target.online);
      r.status = RigStatus.parse({
        ...r.status,
        bridge: { ...r.status.bridge, mode: target.platform === "ios" ? "abs_mouse" : "touch" },
        phone: { ...on.phone, platform: target.platform, lastSeen: target.lastSeen },
        phones: r.status.phones!.map((p) => ({ ...p, active: p.id === target.id })),
      });
      broadcastStatus(r.id);
      return json(RigStatus, r.status);
    }),
    http.post("/api/rigs/:rigId/snapshot", ({ params }) => {
      const r = rig(String(params.rigId));
      if (!r) return fail("not_found", "rig");
      if (!r.status.phone.online) return fail("phone_offline", "no phone socket");
      return json(SnapshotResponse, snapshotFixture);
    }),
    http.post("/api/rigs/:rigId/stop", ({ params }) => {
      const r = rig(String(params.rigId));
      if (!r) return fail("not_found", "rig");
      const runId = r.status.activeRunId;
      r.status = { ...r.status, paused: true, activeRunId: null };
      if (runId) {
        const run = db.runs.find((x) => x.id === runId);
        if (run && !run.endedAt) Object.assign(run, { status: "cancelled", endedAt: db.now(), summary: "Stopped from the kill switch." });
        emit(r.id, runId, { type: "done", outcome: "cancelled", summary: "Stopped from the kill switch." });
      }
      broadcastStatus(r.id);
      return json(RigStatus, r.status);
    }),
    http.post("/api/rigs/:rigId/resume", ({ params }) => {
      const r = rig(String(params.rigId));
      if (!r) return fail("not_found", "rig");
      r.status = { ...r.status, paused: false };
      broadcastStatus(r.id);
      return json(RigStatus, r.status);
    }),

    // ── Runner ──
    http.get("/api/runner", () => json(RunnerStatus, db.runner)),

    // ── Runs ──
    http.get("/api/runs", ({ request }) => {
      const rigId = new URL(request.url).searchParams.get("rigId");
      const runs = db.runs.filter((r) => !rigId || r.rigId === rigId).sort((a, b) => b.startedAt - a.startedAt);
      return json(RunListResponse, { runs });
    }),
    http.get("/api/runs/:runId", ({ params }) => {
      const run = db.runs.find((r) => r.id === params.runId);
      if (!run) return fail("not_found", "run");
      return json(RunDetail, { run, events: db.events.get(run.id) ?? [] });
    }),
    http.post("/api/runs", async ({ request }) => {
      const b = await body(request, StartRunRequest);
      if (b instanceof Response) return b;
      const r = rig(b.rigId);
      if (!r) return fail("not_found", "rig");
      if (!db.runner.online) return fail("runner_offline", "no local agent runner is connected; start it on your Mac");
      if (r.status.paused) return fail("paused", "rig is paused; resume it first");
      if (r.status.activeRunId) return fail("busy", `run ${r.status.activeRunId} is active`);
      const runId = nextId(db, "run");
      db.runs.push({ id: runId, rigId: r.id, kind: "agent", status: "queued", prompt: b.prompt, recipeId: null, recipeVersion: null,
        summary: null, startedAt: db.now(), endedAt: null });
      r.status = { ...r.status, activeRunId: runId };
      appendEvent(db, runId, { type: "status", status: "queued" });
      broadcastStatus(r.id);
      if (opts.live) playScript(r.id, runId, b.prompt, emit, finish);
      return json(StartRunResponse, { runId });
    }),

    // ── Frames ──
    http.get("/api/frames/*", () => (opts.frameImageUrl ? fetch(opts.frameImageUrl) : new HttpResponse(null, { status: 404 }))),


    // ── Recipes ──
    http.get("/api/recipes", () => json(RecipeListResponse, { recipes: db.recipes.map((r) => r.recipe) })),
    http.post("/api/recipes", async ({ request }) => {
      const b = await body(request, RecipeDraft);
      if (b instanceof Response) return b;
      const id = nextId(db, "rcp");
      db.recipes.push({
        recipe: RecipeSummary.parse({ id, name: b.name, platform: b.platform, activeVersion: null, latestVersion: 1, schedule: null }),
        versions: [RecipeVersion.parse({ recipeId: id, version: 1, status: "draft", createdBy: "user", createdAt: db.now(), recipe: { ...b, id, version: 1 } })],
      });
      return json(SaveRecipeResponse, { recipeId: id, version: 1 });
    }),
    http.get("/api/recipes/:id", ({ params }) => {
      const d = summary(String(params.id));
      return d ? HttpResponse.json(d) : fail("not_found", "recipe");
    }),
    http.put("/api/recipes/:id", async ({ request, params }) => {
      const d = summary(String(params.id));
      if (!d) return fail("not_found", "recipe");
      const b = await body(request, RecipeDraft);
      if (b instanceof Response) return b;
      const version = d.recipe.latestVersion + 1;
      d.versions.unshift(RecipeVersion.parse({ recipeId: d.recipe.id, version, status: "draft", createdBy: "user", createdAt: db.now(),
        recipe: { ...b, id: d.recipe.id, version } }));
      d.recipe = { ...d.recipe, latestVersion: version, name: b.name };
      return json(SaveRecipeResponse, { recipeId: d.recipe.id, version });
    }),
    http.post("/api/recipes/:id/versions/:v/promote", ({ params }) => {
      const d = summary(String(params.id));
      const v = d?.versions.find((x) => x.version === Number(params.v));
      if (!d || !v) return fail("not_found", "recipe version");
      for (const x of d.versions) if (x.status === "active") x.status = "retired";
      v.status = "active";
      d.recipe = { ...d.recipe, activeVersion: v.version };
      return json(RecipeSummary, d.recipe);
    }),
    http.post("/api/recipes/:id/run", async ({ request, params }) => {
      const d = summary(String(params.id));
      if (!d) return fail("not_found", "recipe");
      if (d.recipe.activeVersion === null) return fail("bad_request", "recipe has no active version");
      const b = await body(request, RunRecipeRequest);
      if (b instanceof Response) return b;
      const r = rig(b.rigId);
      if (!r) return fail("not_found", "rig");
      if (r.status.paused) return fail("paused", "rig is paused; resume it first");
      const runId = nextId(db, "run");
      db.runs.push({ id: runId, rigId: r.id, kind: "recipe", status: "queued", prompt: null, recipeId: d.recipe.id,
        recipeVersion: d.recipe.activeVersion, summary: null, startedAt: db.now(), endedAt: null });
      appendEvent(db, runId, { type: "status", status: "queued" });
      return json(StartRunResponse, { runId });
    }),
    http.put("/api/recipes/:id/schedule", async ({ request, params }) => {
      const d = summary(String(params.id));
      if (!d) return fail("not_found", "recipe");
      const b = await body(request, ScheduleRequest);
      if (b instanceof Response) return b;
      d.recipe = { ...d.recipe, schedule: b.cron === null ? null : { cron: b.cron, rigId: b.rigId, params: b.params } };
      return json(RecipeSummary, d.recipe);
    }),
    http.post("/api/recipes/:id/webhook-token", ({ params }) =>
      summary(String(params.id)) ? json(WebhookTokenResponse, { token: `wh_${crypto.randomUUID().replaceAll("-", "")}` }) : fail("not_found", "recipe")),
  ];
}

/** The phone app connects (hello): the rig's phone goes online and every open socket hears it. */
export function connectMockPhone(db: MockDb, rigId: string) {
  const r = db.rigs.find((x) => x.id === rigId);
  if (!r) return;
  const on = newRigStatus(rigId, r.platform, true);
  r.status = RigStatus.parse({ ...r.status, phone: on.phone,
    phones: r.status.phones?.map((p) => (p.active ? { ...p, online: true, lastSeen: Date.now() } : p)) });
  pushToRig(rigId, statusMsg(r.status));
}

/** A phone added with "Add another phone" scans its code and says hello. It stays inactive until switched to. */
export function connectMockRigPhone(db: MockDb, rigId: string, phoneId: string, platform?: Platform) {
  const r = db.rigs.find((x) => x.id === rigId);
  if (!r) return;
  r.status = RigStatus.parse({ ...r.status,
    phones: r.status.phones?.map((p) => (p.id === phoneId ? { ...p, online: true, lastSeen: Date.now(), ...(platform ? { platform } : {}) } : p)) });
  pushToRig(rigId, statusMsg(r.status));
}

/** The board joins Wi-Fi and pairs over Bluetooth. */
export function connectMockBoard(db: MockDb, rigId: string) {
  const r = db.rigs.find((x) => x.id === rigId);
  if (!r) return;
  const on = newRigStatus(rigId, r.platform, true);
  r.status = RigStatus.parse({ ...r.status, bridge: on.bridge });
  pushToRig(rigId, statusMsg(r.status));
}

/** A short scripted agent run for local development, pushed over the rig socket. Alarm and Do Not Disturb tasks
 * change a setting and confirm it; anything else ends with an answer. */
function playScript(rigId: string, runId: string, prompt: string, emit: (rigId: string, runId: string, e: RunEvent) => void,
  finish: (runId: string, outcome: "succeeded" | "failed", text: string) => void) {
  const changesSetting = /alarm|disturb/i.test(prompt);
  const steps: Array<[number, () => void]> = [
    [400, () => emit(rigId, runId, { type: "status", status: "running" })],
    [900, () => emit(rigId, runId, { type: "agent_text", text: "Looking at the home screen." })],
    [1500, () => emit(rigId, runId, { type: "frame", frameKey: FIXTURE_FRAME_KEY, w: 460, h: 1024 })],
    [2400, () => emit(rigId, runId, { type: "action", action: { op: "open_app", name: "Settings" }, ok: true })],
    [3000, () => emit(rigId, runId, { type: "frame", frameKey: FIXTURE_FRAME_KEY, w: 460, h: 1024 })],
    [3600, () => emit(rigId, runId, { type: "action", action: { op: "tap", x: 0.5, y: 0.78 }, ok: true })],
    [4200, () => emit(rigId, runId, { type: "frame", frameKey: FIXTURE_FRAME_KEY, w: 460, h: 1024 })],
    [4800, () => {
      if (!changesSetting) return finish(runId, "succeeded", "You're on Android 15 (Funtouch OS 15), security patch 1 October 2026.");
      emit(rigId, runId, { type: "action", action: { op: "tap_text", text: "Confirm", occurrence: 1, approve: false }, ok: true });
    }],
    [5400, () => { if (changesSetting) finish(runId, "succeeded", "Done. The change is confirmed in Settings."); }],
  ];
  for (const [ms, fn] of steps) setTimeout(fn, ms);
}
