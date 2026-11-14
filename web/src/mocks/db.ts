// In-memory backend for MSW: seeded from contracts/fixtures, every record parsed with its contract schema.
import {
  type Platform,
  RecipeDetail,
  RecipeSummary,
  RecipeVersion,
  Rig,
  RigStatus,
  Run,
  type RunnerStatus,
  RunEvent,
  StoredRunEvent,
} from "@esp-auto/contracts";
import recipeDetail from "@esp-auto/contracts/fixtures/RecipeDetail.default.json";
import recipeSms from "@esp-auto/contracts/fixtures/Recipe.sms.json";
import recipeSummary from "@esp-auto/contracts/fixtures/RecipeSummary.default.json";
import rigList from "@esp-auto/contracts/fixtures/RigListResponse.default.json";
import rigOffline from "@esp-auto/contracts/fixtures/RigStatus.offline.json";
import runAgent from "@esp-auto/contracts/fixtures/Run.agent.json";
import runRecipe from "@esp-auto/contracts/fixtures/Run.recipe.json";
import evAction from "@esp-auto/contracts/fixtures/RunEvent.action.json";
import evAgentText from "@esp-auto/contracts/fixtures/RunEvent.agent_text.json";
import evCommand from "@esp-auto/contracts/fixtures/RunEvent.command.json";
import evFrame from "@esp-auto/contracts/fixtures/RunEvent.frame.json";
import evRecipeStep from "@esp-auto/contracts/fixtures/RunEvent.recipe_step.json";
import evStatus from "@esp-auto/contracts/fixtures/RunEvent.status.json";

export type MockRig = Rig & { status: RigStatus };
export type MockDb = {
  rigs: MockRig[];
  runs: Run[];
  events: Map<string, StoredRunEvent[]>;
  recipes: RecipeDetail[];
  runner: RunnerStatus;
  seq: number;
  now: () => number;
};

export const FIXTURE_FRAME_KEY = evFrame.frameKey;

export function nextId(db: MockDb, prefix: string): string {
  db.seq += 1;
  return `${prefix}_${String(db.seq).padStart(4, "0")}`;
}

export function appendEvent(db: MockDb, runId: string, event: RunEvent, ts = db.now()): StoredRunEvent {
  const list = db.events.get(runId) ?? [];
  const stored = StoredRunEvent.parse({ runId, seq: (list.at(-1)?.seq ?? 0) + 1, ts, event: RunEvent.parse(event) });
  list.push(stored);
  db.events.set(runId, list);
  return stored;
}

export function newRigStatus(rigId: string, platform: Platform, online: boolean): RigStatus {
  return RigStatus.parse({
    rigId, paused: false, activeRunId: null,
    bridge: { online, bleConnected: online, lastSeen: online ? Date.now() : null, ...(online ? { fw: "0.1.0", mode: platform === "ios" ? "abs_mouse" : "touch" } : {}) },
    phone: { online, lastSeen: online ? Date.now() : null, ...(online ? { platform, appVer: "0.1.0", screen: platform === "ios" ? { w: 1206, h: 2622 } : { w: 1440, h: 3200 } } : {}) },
  });
}

export function createMockDb(now: () => number = () => Date.now()): MockDb {
  const t = now();
  const db: MockDb = { rigs: [], runs: [], events: new Map(), recipes: [], runner: { online: true, host: "Mac", version: "esp-auto-runner/0.2.0", connectedAt: t - 600_000, lastSeenAt: t - 5_000, activeRunIds: [] }, seq: 0, now };

  const [android] = rigList.rigs.map((r) => ({ ...Rig.parse(r), status: RigStatus.parse(r.status) }));
  // Fixture timestamps are fixed; make "last seen" read as live.
  android!.status.bridge.lastSeen = t - 4_000;
  android!.status.phone.lastSeen = t - 2_000;
  // One board, two phones: the iQOO is active; the iPhone is paired too, waiting to be switched to.
  android!.status.phones = [
    { id: "ph_01", name: "iQOO 11", platform: "android", online: true, active: true, lastSeen: t - 2_000 },
    { id: "ph_02", name: "iPhone 16 Pro", platform: "ios", online: false, active: false, lastSeen: t - 3_600_000 },
  ];
  db.rigs.push(android!);
  db.rigs.push({ ...Rig.parse({ id: "rig_02", name: "iPhone 16 Pro", platform: "ios", createdAt: t - 86_400_000 }),
    status: RigStatus.parse({ ...rigOffline, phones: [{ id: "ph_03", name: "iPhone 16 Pro", platform: "ios", online: false, active: true, lastSeen: null }] }) });

  // A running agent run (the phone is busy), and a failed recipe run.
  const agent = Run.parse({ ...runAgent, startedAt: t - 90_000 });
  db.runs.push(agent, Run.parse({ ...runRecipe, startedAt: t - 3_600_000, endedAt: t - 3_591_000 }));
  const agentEvents: RunEvent[] = [
    RunEvent.parse(evStatus),
    RunEvent.parse({ ...evAgentText, text: "Opening Clock to set the alarm." }),
    RunEvent.parse({ ...evFrame }),
    RunEvent.parse({ type: "action", action: { op: "open_app", name: "Clock" }, ok: true }),
    RunEvent.parse(evCommand),
    RunEvent.parse({ ...evFrame }),
    RunEvent.parse({ ...evAgentText, text: "Clock is open. Tapping the Alarm tab." }),
    RunEvent.parse({ type: "action", action: { op: "tap", x: 0.42, y: 0.31 }, ok: true }),
    RunEvent.parse({ ...evFrame }),
    RunEvent.parse(evAction),
  ];
  agentEvents.forEach((e, i) => appendEvent(db, agent.id, e, t - 90_000 + i * 6_000));
  [
    RunEvent.parse(evStatus),
    RunEvent.parse({ type: "recipe_step", index: 0, ok: true }),
    RunEvent.parse({ type: "recipe_step", index: 1, ok: true }),
    RunEvent.parse(evRecipeStep),
    RunEvent.parse({ type: "done", outcome: "failed", summary: runRecipe.summary }),
  ].forEach((e, i) => appendEvent(db, "run_02", e, t - 3_600_000 + i * 2_000));

  const detail = RecipeDetail.parse(recipeDetail);
  const active = RecipeVersion.parse({ recipeId: detail.recipe.id, version: 1, status: "active", createdBy: "user", createdAt: t - 7 * 86_400_000, recipe: recipeSms });
  db.recipes.push({ recipe: RecipeSummary.parse(recipeSummary), versions: [...detail.versions.map((v) => ({ ...v, createdAt: t - 3_600_000 })), active] });
  return db;
}
