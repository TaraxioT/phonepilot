// HTTP client for /api/*. Every body is parsed with a schema from @phonepilot/contracts; nothing here hand-rolls a shape.
// The website speaks phones first: /api/phones*, /api/clickers, runs by phoneId (contracts/src/api.ts route table).
import {
  ApiError,
  AppBridgeTokenResponse,
  AppNewClickerResponse,
  ClickerListResponse,
  CreatePhoneRequest,
  CreatePhoneResponse,
  DeviceAck,
  DeviceCommand,
  LearnShareRequest,
  LIVE_FRAME_HEADERS,
  LiveFrameRequest,
  PhoneListResponse,
  PhoneSummary,
  RecipeDetail,
  RecipeDraft,
  RecipeListResponse,
  RecipeSummary,
  RenamePhoneRequest,
  RigStatus,
  type Run,
  RunDetail,
  RunListResponse,
  RunnerStatus,
  RunRecipeRequest,
  SaveRecipeResponse,
  ScheduleRequest,
  SetHandsRequest,
  SetPasscodeRequest,
  SnapshotResponse,
  StartRunRequest,
  StartRunResponse,
  WakePhoneRequest,
  WebhookTokenResponse,
  WebSetupProgressRequest,
} from "@phonepilot/contracts";
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

/** A failed /api call. `code` is the ApiError `error` field (e.g. "needs_clicker", "busy"); `detail` its plain text. */
export class ApiRequestError extends Error {
  readonly code: string;
  readonly status: number;
  readonly detail: string | undefined;
  constructor(status: number, code: string, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

/** The error code of anything this module throws (or anything else). */
export function errorCode(e: unknown): string {
  if (e instanceof ApiRequestError) return e.code;
  if (e instanceof z.ZodError) return "bad_response";
  return "network_error";
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
/** A 204: no body. */
const NoContent = z.undefined();

async function request<S extends z.ZodType>(schema: S, method: Method, path: string, body?: unknown): Promise<z.infer<S>> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? { accept: "application/json" } : { accept: "application/json", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin",
    });
  } catch (e) {
    throw new ApiRequestError(0, "network_error", e instanceof Error ? e.message : undefined);
  }
  if (!res.ok) throw await failure(res);
  const text = await res.text();
  let json: unknown = undefined;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new ApiRequestError(res.status, "bad_response", `${method} ${path}: ${parsed.error.issues[0]?.message ?? ""}`);
  return parsed.data;
}

/** The ApiRequestError of a failed response (its ApiError body, or http_<status>). */
async function failure(res: Response): Promise<ApiRequestError> {
  let json: unknown = undefined;
  try {
    json = JSON.parse(await res.text());
  } catch {
    json = undefined;
  }
  const parsed = ApiError.safeParse(json);
  return parsed.success ? new ApiRequestError(res.status, parsed.data.error, parsed.data.detail) : new ApiRequestError(res.status, `http_${res.status}`);
}

/** One live frame: the picture and its pixel size, and when the phone took it. Nothing is stored on the server. */
export type LiveFrameBlob = { blob: Blob; w: number; h: number; ts: number };

/** POST /api/phones/:id/live-frame → the JPEG body with its size and time in LIVE_FRAME_HEADERS. */
async function liveFrame(phoneId: string, body: Partial<LiveFrameRequest> = {}, signal?: AbortSignal): Promise<LiveFrameBlob> {
  let res: Response;
  try {
    res = await fetch(phonePath(phoneId, "/live-frame"), {
      method: "POST", headers: { accept: "image/jpeg", "content-type": "application/json" },
      body: JSON.stringify(LiveFrameRequest.parse(body)), credentials: "same-origin", cache: "no-store", signal,
    });
  } catch (e) {
    throw new ApiRequestError(0, "network_error", e instanceof Error ? e.message : undefined);
  }
  if (!res.ok) throw await failure(res);
  const num = (name: string) => Number(res.headers.get(name) ?? Number.NaN);
  const w = num(LIVE_FRAME_HEADERS.w);
  const h = num(LIVE_FRAME_HEADERS.h);
  const ts = num(LIVE_FRAME_HEADERS.ts);
  if (!(w > 0 && h > 0)) throw new ApiRequestError(res.status, "bad_response", "live-frame: no frame size");
  return { blob: await res.blob(), w, h, ts: Number.isFinite(ts) ? ts : Date.now() };
}

const seg = encodeURIComponent;
/** frameKeys contain slashes ("frames/<hub>/<day>/<id>.jpg"); keep them as path segments. */
export const frameUrl = (frameKey: string) => `/api/frames/${frameKey.split("/").map(seg).join("/")}`;
const phonePath = (phoneId: string, rest = "") => `/api/phones/${seg(phoneId)}${rest}`;

export const api = {
  phones: () => request(PhoneListResponse, "GET", "/api/phones"),
  phone: (phoneId: string) => request(PhoneSummary, "GET", phonePath(phoneId)),
  createPhone: (body: CreatePhoneRequest = {}) => request(CreatePhoneResponse, "POST", "/api/phones", CreatePhoneRequest.parse(body)),
  renamePhone: (phoneId: string, name: string) => request(PhoneSummary, "PATCH", phonePath(phoneId), RenamePhoneRequest.parse({ name })),
  deletePhone: (phoneId: string) => request(NoContent, "DELETE", phonePath(phoneId)),
  attach: (phoneId: string, clickerId: string) => request(PhoneSummary, "POST", phonePath(phoneId, "/attach"), { clickerId }),
  useClicker: (phoneId: string) => request(PhoneSummary, "POST", phonePath(phoneId, "/use-clicker")),
  detach: (phoneId: string) => request(PhoneSummary, "POST", phonePath(phoneId, "/detach")),
  snapshot: (phoneId: string) => request(SnapshotResponse, "POST", phonePath(phoneId, "/snapshot")),
  stop: (phoneId: string) => request(RigStatus, "POST", phonePath(phoneId, "/stop")),
  resume: (phoneId: string) => request(RigStatus, "POST", phonePath(phoneId, "/resume")),
  clickers: () => request(ClickerListResponse, "GET", "/api/clickers"),
  // Remote control and phones left at home ("Unattended" in the contracts route table).
  /** The person's own tap, swipe or key. ok:false acks (ble_disconnected …) are answers, not errors. */
  command: (phoneId: string, cmd: DeviceCommand) => request(DeviceAck, "POST", phonePath(phoneId, "/command"), { cmd: DeviceCommand.parse(cmd) }),
  liveFrame,
  /** Screen on, unlocked, sharing: answers when the bring-up ended (up to about a minute). */
  wake: (phoneId: string, body: Partial<WakePhoneRequest> = {}) => request(PhoneSummary, "POST", phonePath(phoneId, "/wake"), WakePhoneRequest.parse(body)),
  unlock: (phoneId: string) => request(PhoneSummary, "POST", phonePath(phoneId, "/unlock")),
  lock: (phoneId: string) => request(PhoneSummary, "POST", phonePath(phoneId, "/lock")),
  /** Hands the unlock code to the Clicker ("" forgets it). The code goes in this one request and nowhere else. */
  setPasscode: (phoneId: string, passcode: string) => request(NoContent, "PUT", phonePath(phoneId, "/passcode"), SetPasscodeRequest.parse({ passcode })),
  learnShare: (phoneId: string, body: LearnShareRequest = {}) => request(PhoneSummary, "POST", phonePath(phoneId, "/learn-share"), LearnShareRequest.parse(body)),
  /** iPhone: whether the hub switches AssistiveTouch on and off itself (the owner's two Shortcuts). */
  setHands: (phoneId: string, auto: boolean) => request(PhoneSummary, "PUT", phonePath(phoneId, "/hands"), SetHandsRequest.parse({ auto })),
  // Setup over USB (contracts WEB_SETUP_ROUTES): the website's twins of the phone app's setup routes.
  /** A brand-new Clicker for this phone (reuses the phone's never-online one), attached to it, with its server settings. */
  newClicker: (phoneId: string) => request(AppNewClickerResponse, "POST", phonePath(phoneId, "/clickers")),
  /** A fresh key for the phone's attached Clicker (the old one stops working). */
  bridgeToken: (phoneId: string) => request(AppBridgeTokenResponse, "POST", phonePath(phoneId, "/bridge-token")),
  /** Reports a step the computer did (clicker_wifi, clicker_online); stored and pushed like the phone's own. */
  setupProgress: (phoneId: string, body: WebSetupProgressRequest) =>
    request(NoContent, "POST", phonePath(phoneId, "/setup-progress"), WebSetupProgressRequest.parse(body)),
  runner: () => request(RunnerStatus, "GET", "/api/runner"),
  runs: (phoneId?: string) => request(RunListResponse, "GET", phoneId ? `/api/runs?phoneId=${seg(phoneId)}` : "/api/runs"),
  run: (runId: string) => request(RunDetail, "GET", `/api/runs/${seg(runId)}`),
  startRun: (body: { phoneId: string; prompt: string }) => request(StartRunResponse, "POST", "/api/runs", StartRunRequest.parse(body)),
  recipes: () => request(RecipeListResponse, "GET", "/api/recipes"),
  recipe: (id: string) => request(RecipeDetail, "GET", `/api/recipes/${seg(id)}`),
  createRecipe: (draft: RecipeDraft) => request(SaveRecipeResponse, "POST", "/api/recipes", RecipeDraft.parse(draft)),
  saveRecipe: (id: string, draft: RecipeDraft) => request(SaveRecipeResponse, "PUT", `/api/recipes/${seg(id)}`, RecipeDraft.parse(draft)),
  promote: (id: string, version: number) => request(RecipeSummary, "POST", `/api/recipes/${seg(id)}/versions/${version}/promote`),
  runRecipe: (id: string, body: { phoneId: string; params: Record<string, string> }) =>
    request(StartRunResponse, "POST", `/api/recipes/${seg(id)}/run`, RunRecipeRequest.parse(body)),
  schedule: (id: string, body: { cron: string | null; phoneId?: string; params: Record<string, string> }) =>
    request(RecipeSummary, "PUT", `/api/recipes/${seg(id)}/schedule`, ScheduleRequest.parse(body)),
  webhookToken: (id: string) => request(WebhookTokenResponse, "POST", `/api/recipes/${seg(id)}/webhook-token`),
};

export const keys = {
  phones: ["phones"] as const,
  clickers: ["clickers"] as const,
  runner: ["runner"] as const,
  runs: (phoneId?: string) => ["runs", phoneId ?? "all"] as const,
  run: (runId: string) => ["run", runId] as const,
  recipes: ["recipes"] as const,
  recipe: (id: string) => ["recipe", id] as const,
};

// ── Queries ───────────────────────────────────────────────────────────────────────────────────────────────────────
export const usePhones = () => useQuery({ queryKey: keys.phones, queryFn: api.phones });
export const useClickers = (enabled = true) => useQuery({ queryKey: keys.clickers, queryFn: api.clickers, enabled });
/** Whether the AI (the local runner on the Mac) is connected. Polled: it comes and goes with the Mac. */
export const useRunner = () => useQuery({ queryKey: keys.runner, queryFn: api.runner, refetchInterval: 15_000 });
export const useRuns = (phoneId?: string) => useQuery({ queryKey: keys.runs(phoneId), queryFn: () => api.runs(phoneId) });
export const useRun = (runId: string | null) =>
  useQuery({ queryKey: keys.run(runId ?? ""), queryFn: () => api.run(runId!), enabled: !!runId });
export const useRecipes = () => useQuery({ queryKey: keys.recipes, queryFn: api.recipes });
export const useRecipe = (id: string) => useQuery({ queryKey: keys.recipe(id), queryFn: () => api.recipe(id) });

// ── Cache helpers (optimistic updates and live patches) ───────────────────────────────────────────────────────────
/** Writes one phone into the phones list (adds it when missing). */
export function putPhone(qc: QueryClient, phone: PhoneSummary) {
  qc.setQueryData<PhoneListResponse>(keys.phones, (old) => {
    if (!old) return { phones: [phone] };
    return old.phones.some((p) => p.id === phone.id)
      ? { phones: old.phones.map((p) => (p.id === phone.id ? phone : p)) }
      : { phones: [...old.phones, phone] };
  });
}

export function patchPhone(qc: QueryClient, phoneId: string, patch: (p: PhoneSummary) => PhoneSummary) {
  qc.setQueryData<PhoneListResponse>(keys.phones, (old) => (old ? { phones: old.phones.map((p) => (p.id === phoneId ? patch(p) : p)) } : old));
}

/** Adds or updates a run in every runs list it belongs to (this phone's and "all"), newest first. */
export function putRun(qc: QueryClient, run: Run) {
  const upsert = (old: RunListResponse | undefined): RunListResponse | undefined => {
    if (!old) return old;
    const runs = old.runs.some((r) => r.id === run.id) ? old.runs.map((r) => (r.id === run.id ? { ...r, ...run } : r)) : [run, ...old.runs];
    return { runs: runs.sort((a, b) => b.startedAt - a.startedAt) };
  };
  qc.setQueryData<RunListResponse>(keys.runs(), upsert);
  if (run.phoneId) qc.setQueryData<RunListResponse>(keys.runs(run.phoneId), upsert);
  qc.setQueryData<RunDetail>(keys.run(run.id), (old) => (old ? { ...old, run: { ...old.run, ...run } } : old));
}

/** Every run this page knows of, from any cached runs list or run detail. */
export function knownRun(qc: QueryClient, runId: string): Run | undefined {
  const detail = qc.getQueryData<RunDetail>(keys.run(runId));
  if (detail) return detail.run;
  for (const [, data] of qc.getQueriesData<RunListResponse>({ queryKey: ["runs"] })) {
    const hit = data?.runs.find((r) => r.id === runId);
    if (hit) return hit;
  }
  return undefined;
}

// ── Mutations ─────────────────────────────────────────────────────────────────────────────────────────────────────
export function useCreatePhone() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (body?: CreatePhoneRequest) => api.createPhone(body), onSuccess: () => qc.invalidateQueries({ queryKey: keys.phones }) });
}

export function useRenamePhone(phoneId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => api.renamePhone(phoneId, name),
    onMutate: (name) => patchPhone(qc, phoneId, (p) => ({ ...p, name })),
    onSuccess: (phone) => putPhone(qc, phone),
    onError: () => qc.invalidateQueries({ queryKey: keys.phones }),
  });
}

export function useDeletePhone() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (phoneId: string) => api.deletePhone(phoneId),
    onSuccess: (_r, phoneId) => {
      qc.setQueryData<PhoneListResponse>(keys.phones, (old) => (old ? { phones: old.phones.filter((p) => p.id !== phoneId) } : old));
      void qc.invalidateQueries({ queryKey: keys.clickers });
    },
  });
}

/** Attach, Use it here and Detach answer with the phone's new summary; every other phone on that Clicker changes too. */
function useClickerAction<V>(fn: (v: V) => Promise<PhoneSummary>, optimistic?: (qc: QueryClient, v: V) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onMutate: (v) => optimistic?.(qc, v),
    onSuccess: (phone) => {
      putPhone(qc, phone);
      void qc.invalidateQueries({ queryKey: keys.phones });
      void qc.invalidateQueries({ queryKey: keys.clickers });
    },
    onError: () => qc.invalidateQueries({ queryKey: keys.phones }),
  });
}

export const useAttach = (phoneId: string) =>
  useClickerAction((clickerId: string) => api.attach(phoneId, clickerId), (qc, clickerId) => {
    const name = qc.getQueryData<ClickerListResponse>(keys.clickers)?.clickers.find((c) => c.id === clickerId)?.name;
    patchPhone(qc, phoneId, (p) => ({
      ...p, clicker: { ...p.clicker, state: "pending", id: clickerId, connected: false, onPhone: null, ...(name ? { name } : {}) },
    }));
  });

export const useUseClicker = (phoneId: string) =>
  useClickerAction(() => api.useClicker(phoneId), (qc) => patchPhone(qc, phoneId, (p) => ({
    ...p, clicker: { ...p.clicker, state: "here", onPhone: null },
  })));

export const useDetach = (phoneId: string) =>
  useClickerAction(() => api.detach(phoneId), (qc) => patchPhone(qc, phoneId, (p) => ({
    ...p, activeRunId: null, clicker: { state: "none", online: false, connected: false },
  })));

/** Wake, Unlock, Lock and Teach answer with the phone's new summary. */
function usePhoneAction<V>(fn: (v: V) => Promise<PhoneSummary>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: (phone) => putPhone(qc, phone), onError: () => qc.invalidateQueries({ queryKey: keys.phones }) });
}
export const useWake = (phoneId: string) => usePhoneAction((body: Partial<WakePhoneRequest> | void) => api.wake(phoneId, body ?? {}));
export const useUnlock = (phoneId: string) => usePhoneAction(() => api.unlock(phoneId));
export const useLock = (phoneId: string) => usePhoneAction(() => api.lock(phoneId));
export const useLearnShare = (phoneId: string) => usePhoneAction((body: LearnShareRequest | void) => api.learnShare(phoneId, body ?? {}));
export const useSetHands = (phoneId: string) => usePhoneAction((auto: boolean) => api.setHands(phoneId, auto));

export function useSaveRecipe(id: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (draft: RecipeDraft) => (id ? api.saveRecipe(id, draft) : api.createRecipe(draft)),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: keys.recipes });
      void qc.invalidateQueries({ queryKey: keys.recipe(r.recipeId) });
    },
  });
}

export function usePromote(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (version: number) => api.promote(id, version),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.recipe(id) });
      void qc.invalidateQueries({ queryKey: keys.recipes });
    },
  });
}

export function useRunRecipe(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { phoneId: string; params: Record<string, string> }) => api.runRecipe(id, body),
    onSuccess: (_r, v) => {
      void qc.invalidateQueries({ queryKey: keys.runs(v.phoneId) });
      void qc.invalidateQueries({ queryKey: keys.runs() });
      void qc.invalidateQueries({ queryKey: keys.phones });
    },
  });
}

export function useSchedule(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { cron: string | null; phoneId?: string; params: Record<string, string> }) => api.schedule(id, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.recipe(id) });
      void qc.invalidateQueries({ queryKey: keys.recipes });
    },
  });
}

export const useWebhookToken = (id: string) => useMutation({ mutationFn: () => api.webhookToken(id) });
