// Owned by the Lead lane. Bindings declared in wrangler.jsonc.
import { HUB_ERROR_STATUS, hubErrorCode } from "@esp-auto/contracts";
import type { AgentContainer } from "./agent/AgentContainer.js";
import type { DeviceHub } from "./hub/DeviceHub.js";

export interface Env {
  DEVICE_HUB: DurableObjectNamespace<DeviceHub>;
  AGENT: DurableObjectNamespace<AgentContainer>;
  RECIPE_RUN: Workflow;
  DB: D1Database;
  FRAMES: R2Bucket;
  ASSETS: Fetcher;
  /** Public origin of this Worker; the agent container calls /internal/* here. */
  HUB_BASE_URL: string;
  // Secrets
  ANTHROPIC_API_KEY: string;
  /** Optional: needed when ANTHROPIC_API_KEY is not scoped to a workspace (sent as anthropic-workspace-id). */
  ANTHROPIC_WORKSPACE_ID?: string;
  INTERNAL_TOKEN: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
}

export type Handler = (req: Request, env: Env, ctx: ExecutionContext) => Promise<Response>;

export const notImplemented = (what: string): Response =>
  Response.json({ error: "not_implemented", detail: what }, { status: 501 });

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
