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
import { BringUp, HandsState, RunKind, RunStatus, RigStatus, StoredRunEvent } from "./api.js";
import { ClickerFeatures, ClickerHw, DeviceCommand, PointerMode } from "./device.js";
import { FrameResponse, Platform } from "./phone.js";
import { SetupProgress } from "./setup.js";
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

// Phones and Clickers (phones-first, 2026-11-14)
/** POST /api/phones. */
export const CreatePhoneRequest = z.object({ name: z.string().min(1).max(80).optional() });
/** Token shown once. pairingLink = https://<origin>/pair#p=<phoneId>&t=<token> (the QR); phonePairingUri for iPhone. */
export const CreatePhoneResponse = z.object({ phoneId: z.string(), phoneToken: z.string(),
  phonePairingUri: z.string().startsWith("phonebridge://pair?"), pairingLink: z.string().url() });
/** PATCH /api/phones/:phoneId. */
export const RenamePhoneRequest = z.object({ name: z.string().min(1).max(80) });
/**
 * A phone and its Clicker as the website shows it. clicker.state: none = no Clicker · pending = attached on the
 * server, Bluetooth not finished · here = the Clicker serves this phone · elsewhere = attached, but serving `onPhone`
 * ("Clicker on <phone> · Use it here"). connected = here && the Clicker is online and connected to this phone over
 * Bluetooth. updateTo = the firmware version to suggest ("Update the Clicker to …") when a feature needs it, else absent.
 */
export const PhoneSummary = z.object({ id: z.string(), name: z.string(), platform: Platform, createdAt: Ts,
  online: z.boolean(), lastSeen: Ts.nullable(), hubId: z.string(), setup: SetupProgress,
  /** True while the phone has never reported `ready` and has no Clicker attached. */
  onboarding: z.boolean(),
  clicker: z.object({ state: z.enum(["none", "pending", "here", "elsewhere"]), id: z.string().optional(), name: z.string().optional(),
    online: z.boolean(), connected: z.boolean(), onPhone: z.object({ id: z.string(), name: z.string() }).nullable().optional(),
    fw: z.string().optional(), features: ClickerFeatures.optional(), updateTo: z.string().optional() }),
  activeRunId: z.string().nullable(), paused: z.boolean(),
  /** The newest task on this phone, for the sidebar's last-activity line. */
  lastActivity: z.object({ runId: z.string(), text: z.string(), status: RunStatus, at: Ts }).nullable(),
  // ── unattended (2026-11-25); all defaulted, so older summaries stay valid ──
  /** The phone's screen as its app reports it; "unknown" when it doesn't (iPhone). */
  screen: z.enum(["on", "off", "locked", "unknown"]).default("unknown"),
  /** supported = the phone's Clicker can keep and type an unlock code (fw ≥ UNLOCK_FW); saved = it holds one for this phone. */
  unlock: z.object({ supported: z.boolean(), saved: z.boolean() }).default({ supported: false, saved: false }),
  /**
   * Whether screen sharing can start with nobody there. not_needed = this phone shares without a per-session step
   * (Android) · ready = the hub knows where this iPhone's Start Broadcast button is · needs_learning = it doesn't yet:
   * start sharing by hand once, then POST …/learn-share.
   */
  autoShare: z.enum(["not_needed", "ready", "needs_learning"]).default("not_needed"),
  /** The bring-up running for this phone now, if any ("Waking iQOO…"). */
  bringUp: BringUp.nullable().default(null),
  /**
   * iPhone only (null on Android): auto = the hub turns AssistiveTouch on before it needs the pointer and off when it is
   * done, with the owner's two Shortcuts (docs/setup.md; default on); state = what it last left it at (HandsState).
   */
  hands: z.object({ auto: z.boolean(), state: HandsState }).nullable().default(null) });

// Unattended: remote control, waking, unlock code (route table in contracts/src/api.ts)
/** POST /api/phones/:phoneId/live-frame. A small, fast frame for the remote-control view: no OCR, no layout, no settle. */
export const LiveFrameRequest = z.object({ maxSide: z.number().int().min(256).max(1280).default(720), quality: z.number().min(0.3).max(0.9).default(0.5) });
/** Response headers of live-frame (the body is the JPEG): pixel size of the frame and when the phone took it (ms). */
export const LIVE_FRAME_HEADERS = { w: "x-frame-w", h: "x-frame-h", ts: "x-frame-ts" } as const;
/**
 * POST /api/phones/:phoneId/wake. Runs a bring-up and answers when it ended: the screen is on, the phone is unlocked
 * (unlock false = don't type the unlock code) and its screen reaches the hub. 409 phone_locked when it stays locked;
 * 503 phone_offline / bridge_offline when the phone or the Clicker can't be reached; needs_clicker without one.
 * The same bring-up runs by itself, at most once a minute per phone, when a task or routine asks for the screen and the
 * phone is offline, dark or locked.
 */
export const WakePhoneRequest = z.object({ unlock: z.boolean().default(true) });
/**
 * POST /api/phones/:phoneId/unlock (no body) and POST /internal/rigs/:rigId/unlock: wake the screen, bring up the code
 * prompt and type the unlock code (use it when a lock screen is on view). A phone that reports its state and is not
 * locked is left alone: success, nothing typed. 409 phone_locked when the Clicker holds no code for the phone,
 * UNLOCK_MAX_ATTEMPTS is used up, or the hub has stopped trying after repeated failures (the sentence says which).
 * 409 paused for the AI's route while the AI is stopped; 429 busy for the person's commands while a wake or unlock runs.
 *
 * POST /api/phones/:phoneId/learn-share, iPhone only, while it is sharing its screen: the hub opens PhoneBridge, taps its
 * "Stop sharing" button, reads where iOS's sheet puts the Stop Broadcast button (Start Broadcast sits in the same place)
 * and closes the sheet again without stopping. With x and y it skips all that and stores the point given.
 */
export const LearnShareRequest = z.object({ x: z.number().min(0).max(1).optional(), y: z.number().min(0).max(1).optional() });
/** PUT /api/phones/:phoneId/passcode. Printable ASCII, "" forgets it. Passed straight to the Clicker (set_secret), which
 *  must be online; the server keeps nothing. 422 unsupported_on_platform with "Update the Clicker…" on older firmware. */
export const SetPasscodeRequest = z.object({ passcode: z.string().max(64).regex(/^[\x20-\x7E]*$/) });
/**
 * PUT /api/phones/:phoneId/hands (iPhone): auto false = the hub never runs the "Phonepilot Hands On" / "Hands Off"
 * Shortcuts on this phone (for people who keep AssistiveTouch on all the time); true (the default) = it does. → PhoneSummary.
 * 422 unsupported_on_platform on an Android phone.
 */
export const SetHandsRequest = z.object({ auto: z.boolean() });
/**
 * What the person did on the phone from the website since the AI's last request, oldest first, at most
 * USER_ACTIONS_MAX (older ones are dropped). `type` text longer than 200 characters is cut. Sent to the AI as the
 * USER_ACTIONS_HEADER response header (encodeURIComponent of the UserActions JSON) on every /internal/rigs/:rigId/*
 * answer to a request that carried the run's runId, and removed from the hub once sent. No header = nothing happened.
 */
export const UserAction = z.object({ ts: Ts, cmd: DeviceCommand, ok: z.boolean() });
export const UserActions = z.object({ actions: z.array(UserAction).max(20) });
export const USER_ACTIONS_HEADER = "x-user-actions";
export const USER_ACTIONS_MAX = 20;
/** GET /api/phones — oldest first (the order phones were added). */
export const PhoneListResponse = z.object({ phones: z.array(PhoneSummary) });
/** A Clicker of the account. activePhoneId = the phone it serves now; phoneIds = every phone attached to it. */
export const ClickerSummary = z.object({ id: z.string(), name: z.string(), online: z.boolean(), lastSeen: Ts.nullable(),
  fw: z.string().optional(), mode: PointerMode.optional(), bleConnected: z.boolean(), activePhoneId: z.string().nullable(),
  phoneIds: z.array(z.string()), features: ClickerFeatures, hw: ClickerHw.optional() });
/** GET /api/clickers. */
export const ClickerListResponse = z.object({ clickers: z.array(ClickerSummary) });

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
  startedAt: Ts, endedAt: Ts.nullable(),
  /** phones-first: the phone the run was for, and its name when the run started (kept after the phone is deleted). */
  phoneId: z.string().nullable().optional(), phoneName: z.string().nullable().optional() });
/** POST /api/runs. phoneId is the new form; rigId (legacy) runs on that Clicker's active phone. One of them is required. */
export const StartRunRequest = z.object({ phoneId: z.string().optional(), rigId: z.string().optional(), prompt: z.string().min(1).max(4000) })
  .refine((r) => !!(r.phoneId || r.rigId), { message: "phoneId is required" });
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
/**
 * rigId = the Clicker the schedule last ran through (legacy). phones-first: phoneId = the phone it runs on; a schedule
 * whose phone is gone (null or deleted) is paused and needsPhone is true ("needs a phone").
 */
export const RecipeSchedule = z.object({ cron: z.string(), rigId: z.string(), params: z.record(z.string(), z.string()).default({}),
  phoneId: z.string().nullable().optional(), needsPhone: z.boolean().default(false) });
export const RecipeSummary = z.object({ id: z.string(), name: z.string(), platform: Platform, activeVersion: z.number().int().nullable(),
  latestVersion: z.number().int().min(1), schedule: RecipeSchedule.nullable(),
  /** phones-first: the routine's default phone (nullable). */
  phoneId: z.string().nullable().optional() });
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
/** phoneId is the new form; rigId (legacy) runs on that Clicker's active phone. One of them is required. */
export const RunRecipeRequest = z.object({ phoneId: z.string().optional(), rigId: z.string().optional(), params: z.record(z.string(), z.string()).default({}) })
  .refine((r) => !!(r.phoneId || r.rigId), { message: "phoneId is required" });
/** PUT /api/recipes/:id/schedule — cron null removes the schedule. phoneId (new) or rigId (legacy) when cron is set. */
export const ScheduleRequest = z.object({ cron: z.string().nullable(), phoneId: z.string().optional(), rigId: z.string().optional(),
  params: z.record(z.string(), z.string()).default({}) })
  .refine((r) => r.cron === null || !!(r.phoneId || r.rigId), { message: "phoneId is required" });
/** POST /api/recipes/:id/webhook-token — shown once. */
export const WebhookTokenResponse = z.object({ token: z.string() });
/** POST /hooks/recipes/:id/run (Bearer webhookToken) → StartRunResponse */
export const HookRunRequest = z.object({ phoneId: z.string().optional(), rigId: z.string().optional(), params: z.record(z.string(), z.string()).default({}) });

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
export type CreatePhoneRequest = z.infer<typeof CreatePhoneRequest>;
export type CreatePhoneResponse = z.infer<typeof CreatePhoneResponse>;
export type RenamePhoneRequest = z.infer<typeof RenamePhoneRequest>;
export type PhoneSummary = z.infer<typeof PhoneSummary>;
export type PhoneListResponse = z.infer<typeof PhoneListResponse>;
export type LiveFrameRequest = z.infer<typeof LiveFrameRequest>;
export type WakePhoneRequest = z.infer<typeof WakePhoneRequest>;
export type SetPasscodeRequest = z.infer<typeof SetPasscodeRequest>;
export type SetHandsRequest = z.infer<typeof SetHandsRequest>;
export type LearnShareRequest = z.infer<typeof LearnShareRequest>;
export type UserAction = z.infer<typeof UserAction>;
export type UserActions = z.infer<typeof UserActions>;
export type ClickerSummary = z.infer<typeof ClickerSummary>;
export type ClickerListResponse = z.infer<typeof ClickerListResponse>;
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
