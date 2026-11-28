// Bindings declared in wrangler.jsonc.
import { HUB_ERROR_STATUS, hubErrorCode } from "@phonepilot/contracts";
import type { AgentRunner } from "./agent/AgentRunner.js";
import type { DeviceHub } from "./hub/DeviceHub.js";

export interface Env {
  DEVICE_HUB: DurableObjectNamespace<DeviceHub>;
  /** The local agent runner's end of its WebSocket (one instance, RUNNER_DO_NAME). */
  AGENT_RUNNER: DurableObjectNamespace<AgentRunner>;
  RECIPE_RUN: Workflow;
  DB: D1Database;
  FRAMES: R2Bucket;
  ASSETS: Fetcher;
  /** Public origin of this Worker; the local agent runner calls /internal/* here. */
  HUB_BASE_URL: string;
  /** Comma-separated "<TEAMID>.<bundle id>" iOS app IDs for apple-app-site-association; empty → 404 there. */
  APPLE_APP_IDS: string;
  /** Android applicationId for assetlinks.json; empty → 404 there. */
  ANDROID_PACKAGE: string;
  /** Comma-separated SHA-256 signing-cert fingerprints (AA:BB:…) for assetlinks.json; empty → 404 there. */
  ANDROID_CERT_SHA256: string;
  // Secrets
  INTERNAL_TOKEN: string;
  ACCESS_TEAM_DOMAIN: string;
  /** One or more Access application AUD tags, comma-separated; a token matching any of them passes. */
  ACCESS_AUD: string;
}

export type Handler = (req: Request, env: Env, ctx: ExecutionContext) => Promise<Response>;

/** Turns any exception into ApiError JSON: hub codes keep their HUB_ERROR_STATUS, everything else is 500 "internal". */
export const withJsonErrors = (handler: Handler): Handler => async (req, env, ctx) => {
  try {
    return await handler(req, env, ctx);
  } catch (e) {
    const code = hubErrorCode(e);
    if (code) return Response.json({ error: code, detail: e instanceof Error ? e.message : undefined }, { status: HUB_ERROR_STATUS[code] });
    console.error("unhandled", e);
    return Response.json({ error: "internal" }, { status: 500 });
  }
};
