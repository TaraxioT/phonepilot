// MSW handlers for every /api route the computer uses, phones first (contracts/src/api.ts route table), plus the
// per-phone UI socket WS /api/phones/:phoneId/ws. Request bodies are parsed with contract schemas and responses with
// theirs. Behaviour follows cloud/src/routes/phones.ts and cloud/src/phones/service.ts (needs_clicker, busy, 4005 on a
// move, 4004 on removal). The Simulator (sim.ts) plays what the phones and the AI would do.
import {
  type ApiError,
  AttachClickerRequest,
  ClickerListResponse,
  type ClickerSummary,
  clickerFeatures,
  CreatePhoneRequest,
  CreatePhoneResponse,
  HUB_CLOSE,
  HUB_ERROR_STATUS,
  type HubErrorCode,
  PhoneListResponse,
  PhoneSummary,
  RecipeDraft,
  RecipeListResponse,
  RecipeSummary,
  RecipeVersion,
  RenamePhoneRequest,
  RigStatus,
  Run,
  RunDetail,
  RunListResponse,
  RunnerStatus,
  RunRecipeRequest,
  SaveRecipeResponse,
  ScheduleRequest,
  SnapshotResponse,
  StartRunRequest,
  StartRunResponse,
  type StoredRunEvent,
  UiMessage,
  WebhookTokenResponse,
} from "@esp-auto/contracts";
import { http, HttpResponse } from "msw/http";
import { ws } from "msw/ws";
import type { z } from "zod";
import { appendEvent, createMockDb, frameOf, hub, hubIdOf, hubStatus, type MockDb, type MockPhone, nextId, phoneSummary } from "./db";
import { parseSceneKey, sceneSvg } from "./screens";
import { Simulator } from "./sim";

export const phoneSocket = ws.link(/\/api\/phones\/[^/]+\/ws$/);

const NEEDS_CLICKER = "Attach a Clicker so the AI can work on this phone.";
const BUSY = "A task is running with this Clicker. Stop it or wait until it ends.";

const json = <S extends z.ZodType>(schema: S, body: z.input<S>, status = 200) => HttpResponse.json(schema.parse(body) as object, { status });
const fail = (error: HubErrorCode, detail?: string) =>
  HttpResponse.json({ error, ...(detail ? { detail } : {}) } satisfies ApiError, { status: HUB_ERROR_STATUS[error] });
const refuse = (error: "busy" | "conflict", detail: string) => HttpResponse.json({ error, detail } satisfies ApiError, { status: 409 });

async function body<S extends z.ZodType>(req: Request, schema: S): Promise<z.infer<S> | Response> {
  let raw: unknown = {};
  const text = await req.text();
  if (text) {
    try {
      raw = JSON.parse(text);
    } catch {
      return fail("bad_request", "body is not JSON");
    }
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return fail("bad_request", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return parsed.data;
}

const socketPhone = (url: URL) => decodeURIComponent(url.pathname.split("/")[3] ?? "");

/** What the hub side of the mock does: push statuses and events to UI sockets, close them on a move. */
export type MockHubs = {
  pushStatus: (hubId: string) => void;
  pushEvent: (hubId: string, e: StoredRunEvent) => void;
  closePhone: (phoneId: string, code: number) => void;
};

export function mockHubs(db: MockDb): MockHubs {
  const clientsOf = (hubId: string) => [...phoneSocket.clients].filter((c) => {
    const p = db.phones.find((x) => x.id === socketPhone(c.url));
    return p && hubIdOf(p) === hubId;
  });
  return {
    pushStatus: (hubId) => {
      const text = JSON.stringify(UiMessage.parse({ t: "status", status: hubStatus(db, hubId) }));
      for (const c of clientsOf(hubId)) c.send(text);
    },
    pushEvent: (hubId, e) => {
      const text = JSON.stringify(UiMessage.parse({ t: "event", event: e }));
      for (const c of clientsOf(hubId)) c.send(text);
    },
    closePhone: (phoneId, code) => {
      for (const c of [...phoneSocket.clients]) if (socketPhone(c.url) === phoneId) c.close(code, code === HUB_CLOSE.moved ? "moved" : "removed");
    },
  };
}

export type HandlerOptions = {
  /** The simulator plays phones and the AI on its own (dev server). Tests drive it by hand. */
  autoplay?: boolean;
};

export function createMock(db: MockDb = createMockDb(), opts: HandlerOptions = {}) {
  const hubs = mockHubs(db);
  const sim = new Simulator(db, hubs, { autoplay: opts.autoplay ?? false });
  const phone = (id: string) => db.phones.find((p) => p.id === id);
  const summary = (p: MockPhone) => json(PhoneSummary, phoneSummary(db, p));
  const recipe = (id: string) => db.recipes.find((r) => r.recipe.id === id);
  const busyRun = (clickerId: string) => hub(db, clickerId).activeRunId;

  /** Moves a phone to another hub: both hubs hear it, and the phone's UI sockets are closed with 4005. */
  const moved = (p: MockPhone, fromHub: string) => {
    const to = hubIdOf(p);
    if (to !== fromHub) hubs.closePhone(p.id, HUB_CLOSE.moved);
    hubs.pushStatus(fromHub);
    hubs.pushStatus(to);
    sim.changed();
  };

  /** The phone a task is for and its Clicker, or the needs_clicker refusal (cloud servedPhone). */
  const served = (p: MockPhone): { clickerId: string } | Response => {
    if (!p.clickerId) return fail("needs_clicker", NEEDS_CLICKER);
    const c = db.clickers.find((x) => x.id === p.clickerId);
    if (c?.activePhoneId !== p.id) return fail("needs_clicker", `The Clicker is on another phone. Tap Use it here on ${p.name} first.`);
    return { clickerId: p.clickerId };
  };

  const startRun = (p: MockPhone, clickerId: string, fields: Pick<Run, "kind" | "prompt" | "recipeId" | "recipeVersion">) => {
    const runId = nextId(db, "run");
    db.runs.push(Run.parse({ id: runId, rigId: clickerId, status: "queued", summary: null, startedAt: db.now(), endedAt: null,
      phoneId: p.id, phoneName: p.name, ...fields }));
    hub(db, clickerId).activeRunId = runId;
    appendEvent(db, runId, { type: "status", status: "queued" });
    hubs.pushStatus(clickerId);
    sim.runStarted(runId);
    return runId;
  };

  const handlers = [
    phoneSocket.addEventListener("connection", ({ client }) => {
      const p = phone(socketPhone(client.url));
      if (!p) return client.close(HUB_CLOSE.removed, "removed");
      client.send(JSON.stringify(UiMessage.parse({ t: "status", status: hubStatus(db, hubIdOf(p)) })));
    }),

    // ── Phones ──
    http.get("/api/phones", () => json(PhoneListResponse, { phones: db.phones.map((p) => phoneSummary(db, p)) })),
    http.post("/api/phones", async ({ request }) => {
      const b = await body(request, CreatePhoneRequest);
      if (b instanceof Response) return b;
      const taken = new Set(db.phones.map((p) => p.name));
      let n = db.phones.length + 1;
      while (taken.has(`Phone ${n}`)) n++;
      const phoneId = nextId(db, "ph");
      const token = `pt${crypto.randomUUID().replaceAll("-", "")}`;
      db.phones.push({ id: phoneId, name: b.name ?? `Phone ${n}`, platform: "android", createdAt: db.now(), clickerId: null, attachState: null,
        setup: {}, lastSeen: null, online: false, sharing: false, scene: "home", appVer: "0.3.0" });
      sim.phoneCreated(phoneId);
      const origin = location.origin;
      return json(CreatePhoneResponse, {
        phoneId, phoneToken: token,
        phonePairingUri: `phonebridge://pair?u=${encodeURIComponent(origin)}&p=${phoneId}&t=${token}`,
        pairingLink: `${origin}/pair#p=${encodeURIComponent(phoneId)}&t=${token}`,
      }, 201);
    }),
    http.get("/api/phones/:phoneId", ({ params }) => {
      const p = phone(String(params.phoneId));
      return p ? summary(p) : fail("not_found", "phone");
    }),
    http.patch("/api/phones/:phoneId", async ({ request, params }) => {
      const p = phone(String(params.phoneId));
      if (!p) return fail("not_found", "phone");
      const b = await body(request, RenamePhoneRequest);
      if (b instanceof Response) return b;
      p.name = b.name;
      hubs.pushStatus(hubIdOf(p));
      sim.changed();
      return summary(p);
    }),
    http.delete("/api/phones/:phoneId", ({ params }) => {
      const p = phone(String(params.phoneId));
      if (!p) return fail("not_found", "phone");
      const h = hubIdOf(p);
      if (p.clickerId && busyRun(p.clickerId) && db.clickers.find((c) => c.id === p.clickerId)?.activePhoneId === p.id) return refuse("busy", BUSY);
      db.phones = db.phones.filter((x) => x.id !== p.id);
      for (const c of db.clickers) if (c.activePhoneId === p.id) c.activePhoneId = null;
      hubs.closePhone(p.id, HUB_CLOSE.removed);
      hubs.pushStatus(h);
      sim.changed();
      return new HttpResponse(null, { status: 204 });
    }),
    http.post("/api/phones/:phoneId/attach", async ({ request, params }) => {
      const p = phone(String(params.phoneId));
      if (!p) return fail("not_found", "phone");
      const b = await body(request, AttachClickerRequest);
      if (b instanceof Response) return b;
      const c = db.clickers.find((x) => x.id === b.clickerId);
      if (!c) return fail("not_found", "Clicker");
      if (busyRun(c.id)) return refuse("busy", BUSY);
      const from = hubIdOf(p);
      const again = p.clickerId === c.id && p.attachState === "attached";
      p.clickerId = c.id;
      p.attachState = again ? "attached" : "pending";
      c.activePhoneId = p.id;
      moved(p, from);
      if (!again) sim.attachStarted(p.id);
      return summary(p);
    }),
    http.post("/api/phones/:phoneId/use-clicker", ({ params }) => {
      const p = phone(String(params.phoneId));
      if (!p) return fail("not_found", "phone");
      if (!p.clickerId) return fail("needs_clicker", NEEDS_CLICKER);
      const c = db.clickers.find((x) => x.id === p.clickerId)!;
      if (busyRun(c.id)) return refuse("busy", BUSY);
      const servedNow = db.phones.find((x) => x.id === c.activePhoneId);
      if (servedNow && servedNow.id !== p.id && servedNow.platform === p.platform && !clickerFeatures(c.fw).selectPhone) {
        const kind = p.platform === "ios" ? "iPhones" : "Android phones";
        return refuse("conflict", `Update the Clicker to 0.3.0 to switch between two ${kind}.`);
      }
      c.activePhoneId = p.id;
      hubs.pushStatus(c.id);
      sim.changed();
      return summary(p);
    }),
    http.post("/api/phones/:phoneId/detach", ({ params }) => {
      const p = phone(String(params.phoneId));
      if (!p) return fail("not_found", "phone");
      if (!p.clickerId) return summary(p);
      const c = db.clickers.find((x) => x.id === p.clickerId)!;
      if (busyRun(c.id) && c.activePhoneId === p.id) return refuse("busy", BUSY);
      const from = hubIdOf(p);
      p.clickerId = null;
      p.attachState = null;
      if (c.activePhoneId === p.id) c.activePhoneId = null;
      moved(p, from);
      return summary(p);
    }),
    http.post("/api/phones/:phoneId/snapshot", ({ params }) => {
      const p = phone(String(params.phoneId));
      if (!p) return fail("not_found", "phone");
      if (!p.online || !p.sharing) return fail("phone_offline", "no phone socket");
      return json(SnapshotResponse, { frame: { ts: db.now(), ocr: [], pointer: null, ...frameOf(db, p) } });
    }),
    http.post("/api/phones/:phoneId/stop", ({ params }) => {
      const p = phone(String(params.phoneId));
      if (!p) return fail("not_found", "phone");
      const h = hubIdOf(p);
      const state = hub(db, h);
      state.paused = true;
      const runId = state.activeRunId;
      if (runId) sim.finish(runId, "cancelled", "Stopped by user");
      hubs.pushStatus(h);
      return json(RigStatus, hubStatus(db, h));
    }),
    http.post("/api/phones/:phoneId/resume", ({ params }) => {
      const p = phone(String(params.phoneId));
      if (!p) return fail("not_found", "phone");
      const h = hubIdOf(p);
      hub(db, h).paused = false;
      hubs.pushStatus(h);
      return json(RigStatus, hubStatus(db, h));
    }),

    // ── Clickers ──
    http.get("/api/clickers", () => json(ClickerListResponse, {
      clickers: db.clickers.map((c): ClickerSummary => {
        const phoneIds = db.phones.filter((p) => p.clickerId === c.id).map((p) => p.id);
        const st = hubStatus(db, c.id);
        return { id: c.id, name: c.name, online: c.online, lastSeen: c.lastSeen, fw: c.fw, mode: st.bridge.mode, bleConnected: st.bridge.bleConnected,
          activePhoneId: c.activePhoneId && phoneIds.includes(c.activePhoneId) ? c.activePhoneId : null, phoneIds, features: clickerFeatures(c.fw),
          ...(c.hw ? { hw: c.hw } : {}) };
      }),
    })),

    // ── The AI ──
    http.get("/api/runner", () => json(RunnerStatus, db.runner)),

    // ── Runs ──
    http.get("/api/runs", ({ request }) => {
      const phoneId = new URL(request.url).searchParams.get("phoneId");
      const runs = db.runs.filter((r) => !phoneId || r.phoneId === phoneId).sort((a, b) => b.startedAt - a.startedAt).slice(0, 50);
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
      const p = b.phoneId ? phone(b.phoneId) : undefined;
      if (!p) return fail("not_found", "phone");
      const s = served(p);
      if (s instanceof Response) return s;
      if (!db.runner.online) return fail("runner_offline", "no local agent runner is connected");
      const h = hub(db, s.clickerId);
      if (h.paused) return fail("paused", "rig is paused; resume it first");
      if (h.activeRunId) return fail("busy", `run ${h.activeRunId} is active`);
      const runId = startRun(p, s.clickerId, { kind: "agent", prompt: b.prompt, recipeId: null, recipeVersion: null });
      return json(StartRunResponse, { runId });
    }),

    // ── Frames ──
    http.get("/api/frames/*", ({ request }) => {
      const scene = parseSceneKey(new URL(request.url).pathname);
      if (!scene) return new HttpResponse(null, { status: 404 });
      return new HttpResponse(sceneSvg(scene.scene, scene.platform), { headers: { "content-type": "image/svg+xml", "cache-control": "max-age=3600" } });
    }),

    // ── Routines ──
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
      const d = recipe(String(params.id));
      return d ? HttpResponse.json(d) : fail("not_found", "recipe");
    }),
    http.put("/api/recipes/:id", async ({ request, params }) => {
      const d = recipe(String(params.id));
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
      const d = recipe(String(params.id));
      const v = d?.versions.find((x) => x.version === Number(params.v));
      if (!d || !v) return fail("not_found", "recipe version");
      for (const x of d.versions) if (x.status === "active") x.status = "retired";
      v.status = "active";
      d.recipe = { ...d.recipe, activeVersion: v.version };
      return json(RecipeSummary, d.recipe);
    }),
    http.post("/api/recipes/:id/run", async ({ request, params }) => {
      const d = recipe(String(params.id));
      if (!d) return fail("not_found", "recipe");
      if (d.recipe.activeVersion === null) return fail("bad_request", "recipe has no active version");
      const b = await body(request, RunRecipeRequest);
      if (b instanceof Response) return b;
      const p = b.phoneId ? phone(b.phoneId) : undefined;
      if (!p) return fail("not_found", "phone");
      const s = served(p);
      if (s instanceof Response) return s;
      const h = hub(db, s.clickerId);
      if (h.paused) return fail("paused", "rig is paused; resume it first");
      if (h.activeRunId) return fail("busy", `run ${h.activeRunId} is active`);
      const runId = startRun(p, s.clickerId, { kind: "recipe", prompt: null, recipeId: d.recipe.id, recipeVersion: d.recipe.activeVersion });
      return json(StartRunResponse, { runId });
    }),
    http.put("/api/recipes/:id/schedule", async ({ request, params }) => {
      const d = recipe(String(params.id));
      if (!d) return fail("not_found", "recipe");
      const b = await body(request, ScheduleRequest);
      if (b instanceof Response) return b;
      const p = b.phoneId ? phone(b.phoneId) : undefined;
      if (b.cron !== null && !p) return fail("not_found", "phone");
      d.recipe = { ...d.recipe, schedule: b.cron === null ? null
        : { cron: b.cron, rigId: p!.clickerId ?? `phone:${p!.id}`, params: b.params, phoneId: p!.id, needsPhone: false } };
      return json(RecipeSummary, d.recipe);
    }),
    http.post("/api/recipes/:id/webhook-token", ({ params }) =>
      recipe(String(params.id)) ? json(WebhookTokenResponse, { token: `wh${crypto.randomUUID().replaceAll("-", "")}` }) : fail("not_found", "recipe")),
  ];
  return { db, sim, hubs, handlers };
}
