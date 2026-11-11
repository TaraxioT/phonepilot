// Owned by the Lead lane. Bindings declared in wrangler.jsonc.
import type { AgentContainer } from "./agent/AgentContainer.js";
import type { DeviceHub } from "./hub/DeviceHub.js";

export interface Env {
  DEVICE_HUB: DurableObjectNamespace<DeviceHub>;
  AGENT: DurableObjectNamespace<AgentContainer>;
  RECIPE_RUN: Workflow;
  DB: D1Database;
  FRAMES: R2Bucket;
  ASSETS: Fetcher;
  // Secrets
  ANTHROPIC_API_KEY: string;
  INTERNAL_TOKEN: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
}

export type Handler = (req: Request, env: Env, ctx: ExecutionContext) => Promise<Response>;

export const notImplemented = (what: string): Response =>
  Response.json({ error: "not_implemented", detail: what }, { status: 501 });
