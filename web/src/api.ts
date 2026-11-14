// HTTP client for /api/*. Every body is parsed with a schema from @esp-auto/contracts; nothing here hand-rolls a shape.
import {
  AddPhoneRequest,
  AddPhoneResponse,
  ApiError,
  CreateRigRequest,
  CreateRigResponse,
  DeviceAck,
  CommandInput,
  RecipeDetail,
  RecipeDraft,
  RecipeListResponse,
  RecipeSummary,
  RigListResponse,
  RunnerStatus,
  RigStatus,
  Run,
  RunDetail,
  RunListResponse,
  RunRecipeRequest,
  SaveRecipeResponse,
  ScheduleRequest,
  SetActivePhoneRequest,
  SnapshotResponse,
  StartRunRequest,
  StartRunResponse,
  WebhookTokenResponse,
} from "@esp-auto/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { z } from "zod";

/** A failed /api call. `code` is the ApiError `error` field (e.g. "paused", "bridge_offline"), shown to the user as is. */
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

/** The code to show for any error thrown by this module (or anything else). */
export function errorCode(e: unknown): string {
  if (e instanceof ApiRequestError) return e.code;
  if (e instanceof z.ZodError) return "bad_response";
  return "network_error";
}

type Method = "GET" | "POST" | "PUT" | "DELETE";
/** A 204 (DELETE): no body. */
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
  const text = await res.text();
  let json: unknown = undefined;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
  }
  if (!res.ok) {
    const parsed = ApiError.safeParse(json);
    if (parsed.success) throw new ApiRequestError(res.status, parsed.data.error, parsed.data.detail);
    throw new ApiRequestError(res.status, `http_${res.status}`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new ApiRequestError(res.status, "bad_response", `${method} ${path}: ${parsed.error.issues[0]?.message ?? ""}`);
  return parsed.data;
}

const seg = encodeURIComponent;
/** frameKeys contain slashes ("frames/rig/day/id.jpg"); keep them as path segments. */
export const frameUrl = (frameKey: string) => `/api/frames/${frameKey.split("/").map(seg).join("/")}`;

export const api = {
  rigs: () => request(RigListResponse, "GET", "/api/rigs"),
  createRig: (body: CreateRigRequest) => request(CreateRigResponse, "POST", "/api/rigs", CreateRigRequest.parse(body)),
  snapshot: (rigId: string) => request(SnapshotResponse, "POST", `/api/rigs/${seg(rigId)}/snapshot`),
  stop: (rigId: string) => request(RigStatus, "POST", `/api/rigs/${seg(rigId)}/stop`),
  resume: (rigId: string) => request(RigStatus, "POST", `/api/rigs/${seg(rigId)}/resume`),
  addPhone: (rigId: string, body: AddPhoneRequest = {}) =>
    request(AddPhoneResponse, "POST", `/api/rigs/${seg(rigId)}/phones`, AddPhoneRequest.parse(body)),
  deleteRig: (rigId: string) => request(NoContent, "DELETE", `/api/rigs/${seg(rigId)}`),
  removePhone: (rigId: string, phoneId: string) => request(NoContent, "DELETE", `/api/rigs/${seg(rigId)}/phones/${seg(phoneId)}`),
  setActivePhone: (rigId: string, phoneId: string) =>
    request(RigStatus, "POST", `/api/rigs/${seg(rigId)}/active-phone`, SetActivePhoneRequest.parse({ phoneId })),
  command: (rigId: string, body: z.input<typeof CommandInput>) => request(DeviceAck, "POST", `/api/rigs/${seg(rigId)}/command`, CommandInput.parse(body)),
  runner: () => request(RunnerStatus, "GET", "/api/runner"),
  runs: (rigId?: string) => request(RunListResponse, "GET", rigId ? `/api/runs?rigId=${seg(rigId)}` : "/api/runs"),
  run: (runId: string) => request(RunDetail, "GET", `/api/runs/${seg(runId)}`),
  startRun: (body: StartRunRequest) => request(StartRunResponse, "POST", "/api/runs", StartRunRequest.parse(body)),
  recipes: () => request(RecipeListResponse, "GET", "/api/recipes"),
  recipe: (id: string) => request(RecipeDetail, "GET", `/api/recipes/${seg(id)}`),
  createRecipe: (draft: RecipeDraft) => request(SaveRecipeResponse, "POST", "/api/recipes", RecipeDraft.parse(draft)),
  saveRecipe: (id: string, draft: RecipeDraft) => request(SaveRecipeResponse, "PUT", `/api/recipes/${seg(id)}`, RecipeDraft.parse(draft)),
  promote: (id: string, version: number) => request(RecipeSummary, "POST", `/api/recipes/${seg(id)}/versions/${version}/promote`),
  runRecipe: (id: string, body: z.input<typeof RunRecipeRequest>) => request(StartRunResponse, "POST", `/api/recipes/${seg(id)}/run`, RunRecipeRequest.parse(body)),
  schedule: (id: string, body: z.input<typeof ScheduleRequest>) => request(RecipeSummary, "PUT", `/api/recipes/${seg(id)}/schedule`, ScheduleRequest.parse(body)),
  webhookToken: (id: string) => request(WebhookTokenResponse, "POST", `/api/recipes/${seg(id)}/webhook-token`),
};

export const keys = {
  rigs: ["rigs"] as const,
  runner: ["runner"] as const,
  runs: (rigId?: string) => ["runs", rigId ?? "all"] as const,
  run: (runId: string) => ["run", runId] as const,
  recipes: ["recipes"] as const,
  recipe: (id: string) => ["recipe", id] as const,
};

// ── Queries ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** `pollMs` refetches on an interval, e.g. while waiting for a new phone to connect. */
export const useRigs = (opts: { pollMs?: number | false } = {}) =>
  useQuery({ queryKey: keys.rigs, queryFn: api.rigs, refetchInterval: opts.pollMs ?? false });
/** Whether the local agent runner is connected. Polled, since it comes and goes with the user's Mac. */
export const useRunner = () => useQuery({ queryKey: keys.runner, queryFn: api.runner, refetchInterval: 15_000 });
export const useRuns = (rigId?: string) => useQuery({ queryKey: keys.runs(rigId), queryFn: () => api.runs(rigId) });
export const useRun = (runId: string) => useQuery({ queryKey: keys.run(runId), queryFn: () => api.run(runId) });
export const useRecipes = () => useQuery({ queryKey: keys.recipes, queryFn: api.recipes });
export const useRecipe = (id: string) => useQuery({ queryKey: keys.recipe(id), queryFn: () => api.recipe(id) });

// ── Mutations ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** Writes a fresh RigStatus into the rigs list so every view agrees without a refetch. */
export function usePutRigStatus() {
  const qc = useQueryClient();
  return useCallback((status: RigStatus) => {
    qc.setQueryData<RigListResponse>(keys.rigs, (old) =>
      old ? { rigs: old.rigs.map((r) => (r.id === status.rigId ? { ...r, status } : r)) } : old);
  }, [qc]);
}

export function useCreateRig() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: api.createRig, onSuccess: () => qc.invalidateQueries({ queryKey: keys.rigs }) });
}

export function useStop(rigId: string) {
  const put = usePutRigStatus();
  return useMutation({ mutationFn: () => api.stop(rigId), onSuccess: put });
}

export function useResume(rigId: string) {
  const put = usePutRigStatus();
  return useMutation({ mutationFn: () => api.resume(rigId), onSuccess: put });
}

/** Pairs one more phone to this rig's board; the result carries the pairing link (shown once, never cached). */
export function useAddPhone(rigId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body?: AddPhoneRequest) => api.addPhone(rigId, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.rigs }),
  });
}

/** Pairs one more phone to a board picked at call time (Phones page "Add phone" with boards already set up). */
export function useAddPhoneToBoard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ rigId, body }: { rigId: string; body?: AddPhoneRequest }) => api.addPhone(rigId, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.rigs }),
  });
}

/** Removes a stray rig (its board never connected, no runs); the hub answers 409 conflict otherwise. */
export function useDeleteRig() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (rigId: string) => api.deleteRig(rigId),
    onSuccess: (_r, rigId) => {
      qc.setQueryData<RigListResponse>(keys.rigs, (old) => (old ? { rigs: old.rigs.filter((r) => r.id !== rigId) } : old));
      void qc.invalidateQueries({ queryKey: keys.rigs });
    },
  });
}

/** Removes an inactive phone from this rig's board (never the active or last one: 409 conflict). */
export function useRemovePhone(rigId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (phoneId: string) => api.removePhone(rigId, phoneId),
    onSuccess: (_r, phoneId) => {
      qc.setQueryData<RigListResponse>(keys.rigs, (old) => old ? { rigs: old.rigs.map((r) => r.id !== rigId ? r
        : { ...r, status: { ...r.status, phones: r.status.phones?.filter((p) => p.id !== phoneId) } }) } : old);
      void qc.invalidateQueries({ queryKey: keys.rigs });
    },
  });
}

/** Switches the board to another paired phone (the board restarts in that phone's mode). 409 busy during a run. */
export function useSetActivePhone(rigId: string) {
  const qc = useQueryClient();
  const put = usePutRigStatus();
  return useMutation({
    mutationFn: (phoneId: string) => api.setActivePhone(rigId, phoneId),
    onSuccess: (status) => {
      put(status);
      void qc.invalidateQueries({ queryKey: keys.rigs });
    },
  });
}

export const useSnapshot = (rigId: string) => useMutation({ mutationFn: () => api.snapshot(rigId) });

export function useStartRun() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: api.startRun, onSuccess: (_r, v) => qc.invalidateQueries({ queryKey: keys.runs(v.rigId) }) });
}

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

export const useRunRecipe = (id: string) =>
  useMutation({ mutationFn: (body: z.input<typeof RunRecipeRequest>) => api.runRecipe(id, body) });

export function useSchedule(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: z.input<typeof ScheduleRequest>) => api.schedule(id, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.recipe(id) });
      void qc.invalidateQueries({ queryKey: keys.recipes });
    },
  });
}

export const useWebhookToken = (id: string) => useMutation({ mutationFn: () => api.webhookToken(id) });
