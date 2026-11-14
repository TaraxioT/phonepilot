// Request/response bodies for the route table in api.ts. Field names follow the D1 columns in plan tasks C1 and R2.
//
// Routes whose bodies reuse other schemas (contract change 2026-11-12, lane W):
//   POST /api/rigs/:rigId/command   CommandInput → DeviceAck
//   POST /api/rigs/:rigId/stop      → RigStatus      · POST /api/rigs/:rigId/resume → RigStatus
//   POST /api/recipes               RecipeDraft → SaveRecipeResponse (new recipe, version 1)
//   PUT  /api/recipes/:id           RecipeDraft → SaveRecipeResponse (adds a draft version)
//   POST /api/recipes/:id/versions/:v/promote → RecipeSummary
//   PUT  /api/recipes/:id/schedule  ScheduleRequest → RecipeSummary
//   POST /api/recipes/:id/run       RunRecipeRequest → StartRunResponse
//   WS   /api/rigs/:rigId/ws        server → client: UiMessage (JSON text); "ping"/"pong" keepalive is plain text
import { z } from "zod";
import { RunKind, RunStatus, RigStatus, StoredRunEvent } from "./api.js";
import { FrameResponse, Platform } from "./phone.js";
import { Recipe, RecipeDraft } from "./recipe.js";

const Ts = z.number().int(); // epoch ms

// Rigs
export const Rig = z.object({ id: z.string(), name: z.string().min(1).max(80), platform: Platform, createdAt: Ts });
export const RigListResponse = z.object({ rigs: z.array(Rig.extend({ status: RigStatus })) });
/** Both optional for one-click "Add phone": name defaults to "Phone N"; platform defaults to android and is corrected
 * from the phone's hello when it first connects. */
export const CreateRigRequest = z.object({ name: z.string().min(1).max(80).optional(), platform: Platform.optional() });
/** Tokens are shown once; only SHA-256 hashes are stored. */
export const CreateRigResponse = z.object({ rigId: z.string(), bridgeToken: z.string(), phoneToken: z.string(),
  phonePairingUri: z.string().startsWith("phonebridge://pair?"),
  /** https://<origin>/pair#r=<rigId>&t=<phoneToken>: what the website's QR encodes (contracts/src/api.ts). */
  pairingLink: z.string().url() });

/** POST /api/rigs/:rigId/phones. phoneId identifies the phone; the phone authenticates with phoneToken on /ws/phone. */
export const AddPhoneRequest = z.object({ name: z.string().min(1).max(80).optional() });
export const AddPhoneResponse = z.object({ rigId: z.string(), phoneId: z.string(), phoneToken: z.string(),
  phonePairingUri: z.string().startsWith("phonebridge://pair?"), pairingLink: z.string().url() });
/** POST /api/rigs/:rigId/active-phone. */
export const SetActivePhoneRequest = z.object({ phoneId: z.string() });

// Frames
/** A Frame without its bytes; fetch the JPEG from GET /api/frames/:frameKey. */
export const FrameMeta = FrameResponse.omit({ t: true, id: true, jpegB64: true }).extend({ frameKey: z.string() });
/** POST /internal/rigs/:rigId/frame */
export const InternalFrameResponse = z.object({ frame: FrameMeta, jpegB64: z.string() });
/** POST /api/rigs/:rigId/snapshot */
export const SnapshotResponse = z.object({ frame: FrameMeta });
/** POST /internal/rigs/:rigId/clipboard → 204 */
export const ClipboardRequest = z.object({ text: z.string().max(4000) });
/** POST /internal/rigs/:rigId/screenshot. */
export const SaveScreenshotResponse = z.object({ name: z.string() });
/** POST /internal/rigs/:rigId/launch. */
export const LaunchAppRequest = z.object({ name: z.string().min(1).max(100), runId: z.string().optional() });
export const LaunchAppResponse = z.object({ pkg: z.string(), label: z.string() });

// Runs
export const Run = z.object({ id: z.string(), rigId: z.string(), kind: RunKind, status: RunStatus, prompt: z.string().nullable(),
  recipeId: z.string().nullable(), recipeVersion: z.number().int().nullable(), summary: z.string().nullable(),
  startedAt: Ts, endedAt: Ts.nullable() });
export const StartRunRequest = z.object({ rigId: z.string(), prompt: z.string().min(1).max(4000) });
export const StartRunResponse = z.object({ runId: z.string() });
/** GET /api/runs?rigId= — newest first. */
export const RunListResponse = z.object({ runs: z.array(Run) });
/** GET /api/runs/:runId */
export const RunDetail = z.object({ run: Run, events: z.array(StoredRunEvent) });

// Approvals
export const ApprovalState = z.enum(["pending", "approved", "denied", "expired"]);
export const Approval = z.object({ id: z.string(), runId: z.string(), rigId: z.string(), summary: z.string(), frameKey: z.string().nullable(),
  status: ApprovalState, createdAt: Ts, decidedAt: Ts.nullable() });
/** GET /api/approvals?status= — newest first. */
export const ApprovalListResponse = z.object({ approvals: z.array(Approval) });
/** POST /api/approvals/:id */
export const ApprovalDecision = z.object({ decision: z.enum(["approved", "denied"]) });
/** POST /internal/approvals */
export const CreateApprovalRequest = z.object({ runId: z.string(), rigId: z.string(), summary: z.string().min(1).max(300), frameKey: z.string().nullable() });
export const CreateApprovalResponse = z.object({ approvalId: z.string() });
/** GET /internal/approvals/:id?waitMs=25000 — returns early when decided, else the current status after waitMs. */
export const ApprovalStatusResponse = z.object({ status: ApprovalState });

// Recipes
export const RecipeVersionStatus = z.enum(["draft", "active", "retired"]);
export const RecipeSchedule = z.object({ cron: z.string(), rigId: z.string(), params: z.record(z.string(), z.string()).default({}) });
export const RecipeSummary = z.object({ id: z.string(), name: z.string(), platform: Platform, activeVersion: z.number().int().nullable(),
  latestVersion: z.number().int().min(1), schedule: RecipeSchedule.nullable() });
export const RecipeVersion = z.object({ recipeId: z.string(), version: z.number().int().min(1), status: RecipeVersionStatus,
  createdBy: z.enum(["user", "agent"]), createdAt: Ts, recipe: Recipe });
/** GET /api/recipes */
export const RecipeListResponse = z.object({ recipes: z.array(RecipeSummary) });
/** GET /api/recipes/:id */
export const RecipeDetail = z.object({ recipe: RecipeSummary, versions: z.array(RecipeVersion) });
/** POST /internal/recipes (agent save_recipe; a repair passes recipeId to add a draft version) */
export const SaveRecipeRequest = z.object({ runId: z.string(), draft: RecipeDraft, recipeId: z.string().optional() });
export const SaveRecipeResponse = z.object({ recipeId: z.string(), version: z.number().int().min(1) });
/** POST /api/recipes/:id/run */
export const RunRecipeRequest = z.object({ rigId: z.string(), params: z.record(z.string(), z.string()).default({}) });
/** PUT /api/recipes/:id/schedule — cron null removes the schedule. */
export const ScheduleRequest = z.object({ cron: z.string().nullable(), rigId: z.string(), params: z.record(z.string(), z.string()).default({}) });
/** POST /api/recipes/:id/webhook-token — shown once. */
export const WebhookTokenResponse = z.object({ token: z.string() });
/** POST /hooks/recipes/:id/run (Bearer webhookToken) → StartRunResponse */
export const HookRunRequest = z.object({ rigId: z.string().optional(), params: z.record(z.string(), z.string()).default({}) });

// UI socket
/** Every server → UI message on /api/rigs/:rigId/ws. */
export const UiMessage = z.discriminatedUnion("t", [
  z.object({ t: z.literal("status"), status: RigStatus }),
  z.object({ t: z.literal("event"), event: StoredRunEvent }),
]);

export type Rig = z.infer<typeof Rig>;
export type RigListResponse = z.infer<typeof RigListResponse>;
export type CreateRigRequest = z.infer<typeof CreateRigRequest>;
export type CreateRigResponse = z.infer<typeof CreateRigResponse>;
export type FrameMeta = z.infer<typeof FrameMeta>;
export type InternalFrameResponse = z.infer<typeof InternalFrameResponse>;
export type SnapshotResponse = z.infer<typeof SnapshotResponse>;
export type ClipboardRequest = z.infer<typeof ClipboardRequest>;
export type AddPhoneRequest = z.infer<typeof AddPhoneRequest>;
export type AddPhoneResponse = z.infer<typeof AddPhoneResponse>;
export type SetActivePhoneRequest = z.infer<typeof SetActivePhoneRequest>;
export type SaveScreenshotResponse = z.infer<typeof SaveScreenshotResponse>;
export type LaunchAppRequest = z.infer<typeof LaunchAppRequest>;
export type LaunchAppResponse = z.infer<typeof LaunchAppResponse>;
export type Run = z.infer<typeof Run>;
export type StartRunRequest = z.infer<typeof StartRunRequest>;
export type StartRunResponse = z.infer<typeof StartRunResponse>;
export type RunDetail = z.infer<typeof RunDetail>;
export type RunListResponse = z.infer<typeof RunListResponse>;
export type ApprovalListResponse = z.infer<typeof ApprovalListResponse>;
export type RecipeListResponse = z.infer<typeof RecipeListResponse>;
export type UiMessage = z.infer<typeof UiMessage>;
export type ApprovalState = z.infer<typeof ApprovalState>;
export type Approval = z.infer<typeof Approval>;
export type ApprovalDecision = z.infer<typeof ApprovalDecision>;
export type CreateApprovalRequest = z.infer<typeof CreateApprovalRequest>;
export type CreateApprovalResponse = z.infer<typeof CreateApprovalResponse>;
export type ApprovalStatusResponse = z.infer<typeof ApprovalStatusResponse>;
export type RecipeVersionStatus = z.infer<typeof RecipeVersionStatus>;
export type RecipeSchedule = z.infer<typeof RecipeSchedule>;
export type RecipeSummary = z.infer<typeof RecipeSummary>;
export type RecipeVersion = z.infer<typeof RecipeVersion>;
export type RecipeDetail = z.infer<typeof RecipeDetail>;
export type SaveRecipeRequest = z.infer<typeof SaveRecipeRequest>;
export type SaveRecipeResponse = z.infer<typeof SaveRecipeResponse>;
export type RunRecipeRequest = z.infer<typeof RunRecipeRequest>;
export type ScheduleRequest = z.infer<typeof ScheduleRequest>;
export type WebhookTokenResponse = z.infer<typeof WebhookTokenResponse>;
export type HookRunRequest = z.infer<typeof HookRunRequest>;
