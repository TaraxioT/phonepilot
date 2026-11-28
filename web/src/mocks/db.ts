// In-memory backend for MSW (dev server and tests), phones first: phones with their own identity, Clickers attached to
// phones, hubs (a Clicker with its phones, or one phone alone), runs by phone. Seeded from contracts/fixtures; every
// record leaves through its contract schema (handlers.ts), so a shape drift fails loudly.
import {
  type BringUp,
  clickerFeatures,
  type ClickerHw,
  type PhoneSummary,
  type Platform,
  RecipeDetail,
  RecipeSummary,
  RecipeVersion,
  type RigStatus,
  RigStatus as RigStatusSchema,
  Run,
  type RunEvent,
  type RunnerStatus,
  type SetupProgress,
  RunEvent as RunEventSchema,
  StoredRunEvent,
} from "@phonepilot/contracts";
import recipeDetail from "@phonepilot/contracts/fixtures/RecipeDetail.default.json";
import recipeSms from "@phonepilot/contracts/fixtures/Recipe.sms.json";
import recipeNeedsPhone from "@phonepilot/contracts/fixtures/RecipeSummary.needs_phone.json";
import { summarize } from "../phones";
import { type Scene, sceneKey, SCREEN } from "./screens";

export type MockPhone = {
  id: string; name: string; platform: Platform; createdAt: number; clickerId: string | null;
  attachState: "pending" | "attached" | null; setup: SetupProgress; lastSeen: number | null; online: boolean;
  /** Whether it shares its screen (setup "screen" done): snapshots fail with phone_offline until it does. */
  sharing: boolean;
  scene: Scene; appVer: string;
  // ── unattended (all optional, so older literals in tests stay valid) ──
  /** What the screen really shows: on, dark, or the lock screen. Android reports it; an iPhone stops sharing when not on. */
  power?: "on" | "off" | "locked";
  /** The unlock code the simulated Clicker holds for this phone (never leaves the mock). */
  passcode?: string;
  /** iPhone: the hub knows where Start Sharing is. */
  shareLearned?: boolean;
  /** iPhone: the hub switches AssistiveTouch itself (default true), and where it last left it. */
  handsAuto?: boolean;
  hands?: "on" | "off";
  /** Text typed into the open chat's message field; what was typed on the lock screen. */
  typed?: string;
  /** The last tap or swipe on the phone, drawn on the next live frames. */
  touch?: { x: number; y: number; x2?: number; y2?: number; at: number };
  /** Dev switches: wake can't reach the phone; the saved unlock code is wrong; Teach can't find the button. */
  unreachable?: boolean;
  wrongCode?: boolean;
  teachFails?: boolean;
  unlockTries?: number;
};
export type MockClicker = {
  id: string; name: string; fw: string; online: boolean; activePhoneId: string | null; lastSeen: number | null; hw?: ClickerHw;
  /** The key its set_server carries (setup over USB); never shown. */
  bridgeToken?: string;
};
export type MockHub = { paused: boolean; activeRunId: string | null; bringUp?: BringUp | null };
export type MockDb = {
  phones: MockPhone[];
  clickers: MockClicker[];
  hubs: Map<string, MockHub>;
  runs: Run[];
  events: Map<string, StoredRunEvent[]>;
  recipes: RecipeDetail[];
  runner: RunnerStatus;
  seq: number;
  frameN: number;
  now: () => number;
  /** How long each simulated bring-up step takes (ms); tests make it tiny. */
  bringUpStepMs: number;
  /** Commands closer together than this are refused with 429 busy (a dev switch; 0 = off). */
  commandGapMs: number;
  lastCommandAt: number;
};

export type Scenario = "first-run" | "two-phones" | "working";

export function nextId(db: MockDb, prefix: string): string {
  db.seq += 1;
  return `${prefix}_${String(db.seq).padStart(4, "0")}`;
}

export const hubIdOf = (p: Pick<MockPhone, "id" | "clickerId">) => p.clickerId ?? `phone:${p.id}`;

export function hub(db: MockDb, hubId: string): MockHub {
  let h = db.hubs.get(hubId);
  if (!h) db.hubs.set(hubId, (h = { paused: false, activeRunId: null }));
  return h;
}

export function appendEvent(db: MockDb, runId: string, event: RunEvent, ts = db.now()): StoredRunEvent {
  const list = db.events.get(runId) ?? [];
  const stored = StoredRunEvent.parse({ runId, seq: (list.at(-1)?.seq ?? 0) + 1, ts, event: RunEventSchema.parse(event) });
  list.push(stored);
  db.events.set(runId, list);
  return stored;
}

/** A fresh frame key for the phone's current screen (each call a new key, so screens refresh). */
export function frameOf(db: MockDb, p: MockPhone, scene: Scene = p.scene) {
  db.frameN += 1;
  return { frameKey: sceneKey(p.platform, scene, db.frameN), ...SCREEN[p.platform] };
}

/** The hub's status, as DeviceHub.currentStatus builds it. */
export function hubStatus(db: MockDb, hubId: string): RigStatus {
  const h = hub(db, hubId);
  const clicker = db.clickers.find((c) => c.id === hubId) ?? null;
  const phones = clicker ? db.phones.filter((p) => p.clickerId === clicker.id) : db.phones.filter((p) => `phone:${p.id}` === hubId);
  const activeId = clicker ? clicker.activePhoneId : (phones[0]?.id ?? null);
  const active = phones.find((p) => p.id === activeId) ?? null;
  const connected = (p: MockPhone) => !!clicker && clicker.online && p.id === activeId && p.online && p.attachState === "attached";
  return RigStatusSchema.parse({
    rigId: hubId, paused: h.paused, activeRunId: h.activeRunId,
    bridge: clicker
      ? { online: clicker.online, fw: clicker.fw, mode: active?.platform === "ios" ? "abs_mouse" : "touch", bleConnected: !!active && connected(active),
        lastSeen: clicker.lastSeen }
      : { online: false, bleConnected: false, lastSeen: null },
    phone: active
      ? { online: active.online, platform: active.platform, lastSeen: active.lastSeen, appVer: active.appVer,
        ...(active.online ? { screen: active.platform === "ios" ? { w: 1206, h: 2622 } : { w: 1260, h: 2800 } } : {}) }
      : { online: false, lastSeen: null },
    phones: phones.map((p) => ({ id: p.id, name: p.name, platform: p.platform, online: p.online, active: p.id === activeId, lastSeen: p.lastSeen,
      setup: p.setup, attach: clicker ? p.attachState : null, clickerConnected: connected(p),
      // Android's PhoneBridge reports its screen; an iPhone doesn't (absent = unknown).
      ...(p.platform === "android" && p.online ? { screen: p.power ?? "on" } : {}),
      ...(clicker && clickerFeatures(clicker.fw).unlock ? { passcode: !!p.passcode } : {}),
      ...(p.platform === "ios" ? { shareLearned: !!p.shareLearned, handsAuto: p.handsAuto !== false, hands: p.hands ?? "unknown" } : {}) })),
    clicker: clicker ? { id: clicker.id, name: clicker.name, fw: clicker.fw, features: clickerFeatures(clicker.fw), ...(clicker.hw ? { hw: clicker.hw } : {}) } : null,
    bringUp: h.bringUp ?? null,
  });
}

export function phoneSummary(db: MockDb, p: MockPhone): PhoneSummary {
  const last = db.runs.filter((r) => r.phoneId === p.id).sort((a, b) => b.startedAt - a.startedAt)[0];
  const recipeName = (id: string | null) => db.recipes.find((r) => r.recipe.id === id)?.recipe.name ?? null;
  return summarize(
    { id: p.id, name: p.name, platform: p.platform, createdAt: p.createdAt, lastSeen: p.lastSeen, clickerId: p.clickerId,
      attachState: p.attachState, setup: p.setup },
    hubStatus(db, hubIdOf(p)),
    last ? { runId: last.id, text: last.prompt ?? recipeName(last.recipeId) ?? last.summary ?? "Task", status: last.status, at: last.startedAt } : null,
  );
}

const done = (at: number) => ({ state: "done" as const, at });

function seedRecipes(db: MockDb, t: number, scheduledOn: string | null) {
  const detail = RecipeDetail.parse(recipeDetail);
  const active = RecipeVersion.parse({ recipeId: detail.recipe.id, version: 1, status: "active", createdBy: "user", createdAt: t - 7 * 86_400_000, recipe: recipeSms });
  const summary = RecipeSummary.parse({ ...recipeNeedsPhone, name: detail.recipe.name, latestVersion: 2, phoneId: scheduledOn,
    schedule: { ...recipeNeedsPhone.schedule, params: { text: "Good morning" }, phoneId: scheduledOn, needsPhone: scheduledOn === null } });
  db.recipes.push({ recipe: summary, versions: [...detail.versions.map((v) => ({ ...v, createdAt: t - 3_600_000 })), active] });
}

/**
 * first-run: no phones yet; one Clicker online, not attached (after "clear phones"). two-phones: iQOO with the Clicker
 * and some history, the iPhone attached to the same Clicker ("Clicker on iQOO"). working: two-phones with a task
 * running on the iQOO.
 */
export function createMockDb(scenario: Scenario = "two-phones", now: () => number = () => Date.now()): MockDb {
  const t = now();
  const db: MockDb = {
    phones: [], clickers: [], hubs: new Map(), runs: [], events: new Map(), recipes: [], seq: 100, frameN: 0, now,
    bringUpStepMs: 700, commandGapMs: 0, lastCommandAt: 0,
    runner: { online: true, host: "Mac", version: "phonepilot-runner/0.2.0", connectedAt: t - 600_000, lastSeenAt: t - 5_000, activeRunIds: [] },
  };
  db.clickers.push({ id: "clk_f429", name: "Phonepilot Keyboard F429", fw: "0.3.5", online: true, activePhoneId: null, lastSeen: t - 3_000,
    hw: { screen: { sda: 41, scl: 40, addr: 60, w: 72, h: 40 }, led: "ws2812", ledPin: 39 } });
  if (scenario === "first-run") {
    seedRecipes(db, t, null);
    return db;
  }

  const setupDone = (from: number, platform: Platform): SetupProgress => ({
    linked: done(from), screen: done(from + 20_000), permissions: done(from + 40_000), clicker_found: done(from + 60_000),
    clicker_connected: done(from + 70_000), ...(platform === "android" ? { clicker_online: done(from + 80_000) } : {}),
    test_tap: done(from + 90_000), ready: done(from + 100_000),
  });
  const iqoo: MockPhone = { id: "ph_iqoo", name: "iQOO", platform: "android", createdAt: t - 3 * 86_400_000, clickerId: "clk_f429",
    attachState: "attached", setup: setupDone(t - 3 * 86_400_000, "android"), lastSeen: t - 2_000, online: true, sharing: true, scene: "home", appVer: "0.3.0" };
  const iphone: MockPhone = { id: "ph_iphone", name: "iPhone", platform: "ios", createdAt: t - 2 * 86_400_000, clickerId: "clk_f429",
    attachState: "attached", setup: setupDone(t - 2 * 86_400_000, "ios"), lastSeen: t - 60_000, online: true, sharing: true, scene: "lock", appVer: "0.3.0" };
  db.phones.push(iqoo, iphone);
  db.clickers[0]!.activePhoneId = iqoo.id;
  seedRecipes(db, t, iqoo.id);

  const history: Array<[string, string, number, RunEvent[]]> = [
    ["Check the battery", "The battery is at 82% and charging. It will be full by 11:20.", t - 26 * 3_600_000, [
      { type: "status", status: "running" },
      { type: "agent_text", text: "Opening Settings." },
      { type: "action", action: { op: "open_app", name: "Settings" }, ok: true },
      { type: "frame", ...frameOf(db, iqoo, "settings") },
      { type: "action", action: { op: "tap", x: 0.5, y: 0.41 }, ok: true },
      { type: "frame", ...frameOf(db, iqoo, "battery") },
    ]],
    ["Send Mum a WhatsApp saying I'll be there at 1", "Sent Mum “I'll be there at 1” on WhatsApp.", t - 50 * 60_000, [
      { type: "status", status: "running" },
      { type: "action", action: { op: "open_app", name: "WhatsApp" }, ok: true },
      { type: "frame", ...frameOf(db, iqoo, "whatsapp") },
      { type: "action", action: { op: "tap", x: 0.42, y: 0.25 }, ok: true },
      { type: "frame", ...frameOf(db, iqoo, "chat") },
      { type: "action", action: { op: "type", text: "I'll be there at 1" }, ok: true },
      { type: "action", action: { op: "tap_text", text: "Send", occurrence: 1, approve: false }, ok: true },
      { type: "frame", ...frameOf(db, iqoo, "chat") },
    ]],
  ];
  for (const [prompt, summary, at, events] of history) {
    const id = nextId(db, "run");
    db.runs.push(Run.parse({ id, rigId: "clk_f429", kind: "agent", status: "succeeded", prompt, recipeId: null, recipeVersion: null, summary,
      startedAt: at, endedAt: at + events.length * 7_000 + 4_000, phoneId: iqoo.id, phoneName: iqoo.name }));
    [...events, { type: "done", outcome: "succeeded", summary } as RunEvent].forEach((e, i) => appendEvent(db, id, e, at + (i + 1) * 7_000));
  }

  if (scenario === "working") {
    const id = nextId(db, "run");
    db.runs.push(Run.parse({ id, rigId: "clk_f429", kind: "agent", status: "running", prompt: "Turn on Do Not Disturb", recipeId: null, recipeVersion: null,
      summary: null, startedAt: t - 20_000, endedAt: null, phoneId: iqoo.id, phoneName: iqoo.name }));
    hub(db, "clk_f429").activeRunId = id;
    iqoo.scene = "dnd";
    const events: RunEvent[] = [
      { type: "status", status: "running" },
      { type: "agent_text", text: "Opening Settings." },
      { type: "action", action: { op: "open_app", name: "Settings" }, ok: true },
      { type: "frame", ...frameOf(db, iqoo, "settings") },
      { type: "action", action: { op: "tap", x: 0.5, y: 0.6 }, ok: true },
      { type: "frame", ...frameOf(db, iqoo, "dnd") },
      { type: "agent_text", text: "Turning on Do Not Disturb" },
    ];
    events.forEach((e, i) => appendEvent(db, id, e, t - 20_000 + i * 2_500));
  }
  return db;
}
