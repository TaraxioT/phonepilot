// The local agent runner (T3 Code pattern): the Agent SDK runs on the user's own machine under their own `claude`
// login, and keeps ONE outbound WebSocket to the Worker:
//   WS /ws/runner (Bearer INTERNAL_TOKEN) → AgentRunner DO, name RUNNER_DO_NAME.
// Runs still report through the Worker's /internal/* HTTP routes (events, phone commands, frames), exactly as the
// container did; the socket only carries start/cancel and liveness. Messages are JSON text frames.
// "ping" → "pong" (bare strings) is answered by the DO without waking it.
import { z } from "zod";
import { StartAgentRun } from "./api.js";
import { HubErrorCode } from "./errors.js";

export const RUNNER_PROTOCOL = 1;
/** One runner per deployment (single user, one machine). */
export const RUNNER_DO_NAME = "default";
/** The runner sends a heartbeat this often. */
export const RUNNER_HEARTBEAT_MS = 20_000;
/** No message from the runner for this long = offline (a newer socket replaces an older one at once). */
export const RUNNER_STALE_MS = 90_000;
/** How long the Worker waits for `accepted`/`rejected` after sending `start`. */
export const RUNNER_START_TIMEOUT_MS = 10_000;

// Runner → Worker
export const RunnerHello = z.object({
  t: z.literal("hello"),
  protocol: z.literal(RUNNER_PROTOCOL),
  /** Runner build, e.g. "phonepilot-runner/0.2.0". */
  version: z.string(),
  /** Machine name, shown in the UI. */
  host: z.string(),
  /** Runs this process is executing right now (non-empty after a reconnect mid-run). */
  activeRunIds: z.array(z.string()),
});
export const RunnerHeartbeat = z.object({ t: z.literal("heartbeat"), activeRunIds: z.array(z.string()) });
export const RunnerAccepted = z.object({ t: z.literal("accepted"), runId: z.string() });
/** `busy`: that phone, or its Clicker, already has a run here · `internal`: anything else. */
export const RunnerRejected = z.object({ t: z.literal("rejected"), runId: z.string(), error: HubErrorCode, detail: z.string().optional() });
export const RunnerToWorker = z.discriminatedUnion("t", [RunnerHello, RunnerHeartbeat, RunnerAccepted, RunnerRejected]);

// Worker → Runner
/** Idempotent: a runId the runner is already executing is answered with `accepted` again. */
export const RunnerStart = z.object({ t: z.literal("start"), run: StartAgentRun });
/** Unknown runIds are ignored. */
export const RunnerCancel = z.object({ t: z.literal("cancel"), runId: z.string() });
export const WorkerToRunner = z.discriminatedUnion("t", [RunnerStart, RunnerCancel]);

/** GET /api/runner (Access). Times are epoch ms. */
export const RunnerStatus = z.object({
  online: z.boolean(),
  host: z.string().optional(),
  version: z.string().optional(),
  connectedAt: z.number().optional(),
  lastSeenAt: z.number().optional(),
  activeRunIds: z.array(z.string()),
});

export type RunnerHello = z.infer<typeof RunnerHello>;
export type RunnerHeartbeat = z.infer<typeof RunnerHeartbeat>;
export type RunnerAccepted = z.infer<typeof RunnerAccepted>;
export type RunnerRejected = z.infer<typeof RunnerRejected>;
export type RunnerToWorker = z.infer<typeof RunnerToWorker>;
export type RunnerStart = z.infer<typeof RunnerStart>;
export type RunnerCancel = z.infer<typeof RunnerCancel>;
export type WorkerToRunner = z.infer<typeof WorkerToRunner>;
export type RunnerStatus = z.infer<typeof RunnerStatus>;
