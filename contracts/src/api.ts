// HTTP shapes (public /api/*, internal /internal/*) and the run event stream.
import { z } from "zod";
import { Action, ActionError } from "./action.js";
import { ClickerFeatures, ClickerHw, DeviceAck, DeviceCommand, PointerMode } from "./device.js";
import { SetupProgress } from "./setup.js";
import { type Frame, FrameOptions, Platform, type TreeOptions, type TreeSnapshot } from "./phone.js";

export const RunKind = z.enum(["agent", "recipe", "repair"]);
export const RunStatus = z.enum(["queued", "running", "waiting_approval", "succeeded", "failed", "cancelled"]);
export const RunEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("status"), status: RunStatus }),
  z.object({ type: z.literal("agent_text"), text: z.string() }),
  z.object({ type: z.literal("action"), action: Action, ok: z.boolean(), error: ActionError.optional(), detail: z.string().optional() }),
  z.object({ type: z.literal("command"), cmd: DeviceCommand, ack: DeviceAck }),
  z.object({ type: z.literal("frame"), frameKey: z.string(), w: z.number().int(), h: z.number().int() }),
  z.object({ type: z.literal("approval"), approvalId: z.string(), status: z.enum(["pending", "approved", "denied", "expired"]), summary: z.string() }),
  z.object({ type: z.literal("recipe_step"), index: z.number().int(), ok: z.boolean(), error: ActionError.optional() }),
  z.object({ type: z.literal("done"), outcome: z.enum(["succeeded", "failed", "cancelled"]), summary: z.string() }),
]);
export const StoredRunEvent = z.object({ runId: z.string(), seq: z.number().int(), ts: z.number().int(), event: RunEvent });
/** The Clicker's pointer mode for each phone kind: each mode is its own Bluetooth identity with its own bond. */
export const MODE_FOR_PLATFORM: Record<z.infer<typeof Platform>, z.infer<typeof PointerMode>> = { android: "touch", ios: "abs_mouse" };

/**
 * Status of one hub: a Clicker with the phones attached to it, or (rigId "phone:<phoneId>", clicker null) one phone
 * with no Clicker. `phone` describes the phone the Clicker serves now (the active phone).
 */
export const RigStatus = z.object({ rigId: z.string(), paused: z.boolean(), activeRunId: z.string().nullable(),
  bridge: z.object({ online: z.boolean(), fw: z.string().optional(), mode: PointerMode.optional(), bleConnected: z.boolean(), lastSeen: z.number().int().nullable() }),
  phone: z.object({ online: z.boolean(), platform: Platform.optional(), screen: z.object({ w: z.number(), h: z.number() }).optional(), appVer: z.string().optional(), lastSeen: z.number().int().nullable() }),
  /**
   * Every phone of this hub. Exactly one is active on a Clicker hub. Optional: older hubs omit it.
   * phones-first additions (optional): setup = the phone's onboarding progress; attach = the Clicker link state
   * ("pending" = server linked, Bluetooth not finished); clickerConnected = this phone is active and the Clicker is
   * online, connected over Bluetooth, in this phone's mode (and, fw ≥ 0.3.0, serving this phone's bond).
   */
  phones: z.array(z.object({ id: z.string(), name: z.string(), platform: Platform, online: z.boolean(), active: z.boolean(),
    lastSeen: z.number().int().nullable(),
    setup: SetupProgress.optional(), attach: z.enum(["pending", "attached"]).nullable().optional(),
    clickerConnected: z.boolean().optional() })).optional(),
  /** phones-first: the hub's Clicker; null on a phone-only hub. Optional: older hubs omit it. */
  clicker: z.object({ id: z.string(), name: z.string(), fw: z.string().optional(), features: ClickerFeatures,
    hw: ClickerHw.optional() }).nullable().optional(),
  /** Only on /app/* responses: the calling phone's id, so a phone app can tell whether it holds the Clicker. */
  you: z.string().optional() });
export const CommandInput = z.object({ cmd: DeviceCommand, runId: z.string().optional() });
/**
 * Runs start BY PHONE: phoneId is the phone the task is for; rigId is the hub (its Clicker) the server resolved when the
 * run started, which the agent uses for /internal/rigs/:rigId/* (a Clicker can't move while a run holds it).
 * phoneId/phoneName are optional only so a runner can still read a start from an older Worker.
 */
export const StartAgentRun = z.object({ runId: z.string(), rigId: z.string(), phoneId: z.string().optional(), phoneName: z.string().optional(),
  kind: z.enum(["agent", "repair"]), prompt: z.string().min(1),
  platform: Platform, repair: z.object({ recipeId: z.string(), version: z.number().int(), failedIndex: z.number().int(), error: ActionError }).optional() });

export type RunKind = z.infer<typeof RunKind>;
export type RunStatus = z.infer<typeof RunStatus>;
export type RunEvent = z.infer<typeof RunEvent>;
export type StoredRunEvent = z.infer<typeof StoredRunEvent>;
export type RigStatus = z.infer<typeof RigStatus>;
export type CommandInput = z.infer<typeof CommandInput>;
export type StartAgentRun = z.infer<typeof StartAgentRun>;

/** Implemented by DO RPC (cloud) and by HTTP (agent). */
export interface HubClient {
  sendCommand(input: z.input<typeof CommandInput>): Promise<z.infer<typeof DeviceAck>>;
  getFrame(opts: Partial<z.infer<typeof FrameOptions>> & { runId?: string }): Promise<Frame>;
  /** Throws unsupported_on_platform on ios. */
  setClipboard(text: string): Promise<void>;
  /**
   * Accessibility tree only, no image (phones with caps.events). Throws unsupported_on_platform when the phone has no
   * event source (iOS, or the Android accessibility service is off): fall back to getFrame.
   */
  getTree?(opts: Partial<TreeOptions> & { runId?: string }): Promise<TreeSnapshot>;
  /** Phone-side wait for text in the tree (see WaitRequest). Same unsupported_on_platform rule as getTree. */
  waitText?(req: WaitTextInput): Promise<WaitTextResult>;
  /** Saves the current screen to the phone's gallery; resolves with the file name. unsupported_on_platform without caps.saveImage. */
  saveScreenshot?(opts?: { runId?: string }): Promise<{ name: string }>;
  /**
   * Opens an app by name on the phone itself (caps.launch). Throws not_found (no such app), bad_request (ambiguous: the
   * detail lists the candidates as "Label (pkg)"), unsupported_on_platform without caps.launch: fall back to the UI flow.
   */
  launchApp?(input: { name: string; runId?: string }): Promise<{ pkg: string; label: string }>;
}

export interface WaitTextInput { text: string; absent?: boolean; timeoutMs?: number; quietMs?: number; maxSettleMs?: number; runId?: string }
export interface WaitTextResult { hit: boolean; tree: TreeSnapshot }

// Route table (paths are contract; handlers belong to lanes).
// phones-first (2026-11-14): the website uses /api/phones* and /api/clickers; /api/rigs* stay as legacy routes on top of
// the new tables. Phone-scoped routes resolve the phone → its hub on every request.
//  GET  /api/phones → PhoneListResponse · POST /api/phones {name?} → CreatePhoneResponse (pairing link; token shown once)
//  GET  /api/phones/:phoneId → PhoneSummary · PATCH /api/phones/:phoneId {name} → PhoneSummary
//  DELETE /api/phones/:phoneId → 204 (409 busy while a run uses it; its Clicker stays, serving no phone if it served this one)
//  WS   /api/phones/:phoneId/ws (Access) → its hub's UI socket (UiMessage). Closed with HUB_CLOSE.moved when the phone
//       changes hub: reconnect to the same URL.
//  POST /api/phones/:phoneId/attach AttachClickerRequest → PhoneSummary (attach "pending" until Bluetooth connects)
//  POST /api/phones/:phoneId/use-clicker → PhoneSummary ("Use it here") · POST /api/phones/:phoneId/detach → PhoneSummary
//  POST /api/phones/:phoneId/{snapshot|stop|resume|command} → as the /api/rigs/:rigId/* routes, on the phone's hub
//  GET  /api/clickers → ClickerListResponse
//  POST /api/runs StartRunRequest {phoneId,prompt} → {runId} (409 needs_clicker) · GET /api/runs?phoneId=
// Legacy table:
//  WS   /ws/bridge?rig=ID   (Bearer bridgeToken)          → DeviceHub tag "bridge"
//  WS   /ws/phone?rig=ID    (Bearer phoneToken)           → DeviceHub tag "phone"
//  WS   /ws/runner          (Bearer INTERNAL_TOKEN)        → AgentRunner DO "default" (contracts/src/runner.ts)
//  GET  /api/runner (Access) → RunnerStatus
//  WS   /api/rigs/:rigId/ws (Access)                      → DeviceHub tag "ui"  (pushes RigStatus + StoredRunEvent)
//  GET  /api/rigs · POST /api/rigs {name,platform} → {rigId,bridgeToken,phoneToken,phonePairingUri}
//  POST /api/rigs/:rigId/phones {name?} → AddPhoneResponse (pair one more phone to this rig's board)
//  DELETE /api/rigs/:rigId → 204 (only a rig whose board never connected and that has no runs; else 409 conflict)
//  DELETE /api/rigs/:rigId/phones/:phoneId → 204 (not the active phone, not the last phone: 409)
//  POST /api/rigs/:rigId/active-phone {phoneId} → RigStatus (switch the board to that phone: set_mode touch for
//       android / abs_mouse for ios, the board restarts under that mode's Bluetooth identity; 409 busy during a run)
//  POST /api/rigs/:rigId/{snapshot|command|stop|resume}
//  POST /api/runs {rigId,prompt} → {runId} · GET /api/runs?rigId= · GET /api/runs/:runId → {run, events: StoredRunEvent[]}
//  GET  /api/frames/:frameKey → image/jpeg
//  GET  /api/approvals?status=pending · POST /api/approvals/:id {decision:"approved"|"denied"}
//  GET/POST /api/recipes · GET/PUT /api/recipes/:id · POST /api/recipes/:id/versions/:v/promote
//  POST /api/recipes/:id/run {rigId,params} · PUT /api/recipes/:id/schedule {cron|null,rigId,params} · POST /api/recipes/:id/webhook-token
//  POST /hooks/recipes/:id/run (Bearer webhookToken) {rigId?,params}
//  POST /internal/rigs/:rigId/commands CommandInput → DeviceAck
//  POST /internal/rigs/:rigId/frame FrameOptions&{runId?} → {frame without jpeg, jpegB64}
//  POST /internal/rigs/:rigId/tree TreeOptions&{runId?} → TreeSnapshot (nothing stored in R2)
//  POST /internal/rigs/:rigId/wait WaitTextInput → WaitTextResult
//  POST /internal/rigs/:rigId/screenshot {runId?} → SaveScreenshotResponse
//  POST /internal/rigs/:rigId/launch {name, runId?} → LaunchAppResponse
//  POST /internal/rigs/:rigId/clipboard {text} · GET /internal/rigs/:rigId/status
//  POST /internal/approvals {runId,rigId,summary,frameKey} → {approvalId}
//  GET  /internal/approvals/:id?waitMs=25000 → {status}
//  POST /internal/runs/:runId/events RunEvent → 204
//  POST /internal/recipes {runId, draft: RecipeDraft, recipeId?} → {recipeId, version}
// Phone pairing URI: phonebridge://pair?u=<urlencoded worker origin>&p=<phoneId>&t=<phoneToken>
// Pairing link (preferred, one scan with the phone's camera): https://<worker origin>/pair#p=<phoneId>&t=<phoneToken>
//   The older r=<rigId> form is still accepted everywhere (the server resolves by token; r and p are informational).
//   Apps link a URL whose origin is our own server WITHOUT a confirm dialog, also via phonebridge://: only our server can
//   mint a token that works, so a hostile page gains nothing.
//   Android App Link / iOS Universal Link: opens PhoneBridge directly; the origin is the link's own origin, so a link
//   from a verified origin needs no confirmation. The token sits in the fragment, so it never reaches the server; if
//   the app isn't installed the /pair page (public, outside Access) explains how to get it.
