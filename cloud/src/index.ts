// Owned by the Lead lane. FROZEN after Wave 0 — lanes implement the modules this file delegates to.
import { type Env, withJsonErrors } from "./env.js";
import { handleRecipes } from "./recipes/routes.js";
import { handleScheduled } from "./recipes/scheduler.js";
import { handleApi } from "./routes/api.js";
import { handleApp } from "./routes/app.js";
import { handleInternal } from "./routes/internal.js";
import { AASA_PATH, appleAppSiteAssociation } from "./routes/wellKnown.js";
import { handleWs } from "./routes/ws.js";

export { AgentRunner } from "./agent/AgentRunner.js";
export { DeviceHub } from "./hub/DeviceHub.js";
export { RecipeRunWorkflow } from "./recipes/RecipeRunWorkflow.js";
export type { Env } from "./env.js";

const route = withJsonErrors(async (req, env, ctx) => {
  const { pathname } = new URL(req.url);
  if (pathname.startsWith("/ws/")) return handleWs(req, env, ctx);
  if (pathname === "/api/recipes" || pathname.startsWith("/api/recipes/") || pathname.startsWith("/hooks/")
    || pathname === "/internal/recipes" || pathname.startsWith("/internal/recipes/")) {
    return handleRecipes(req, env, ctx);
  }
  if (pathname.startsWith("/internal/")) return handleInternal(req, env, ctx);
  if (pathname.startsWith("/api/")) return handleApi(req, env, ctx);
  // Phone app API: phone-token auth, outside Cloudflare Access (contracts/src/setup.ts APP_ROUTES).
  if (pathname.startsWith("/app/")) return handleApp(req, env, ctx);
  // Public (Access bypass), Worker-first so it gets content-type application/json.
  if (pathname === AASA_PATH) return appleAppSiteAssociation(req);
  return env.ASSETS.fetch(req);
});

export default {
  fetch: (req, env, ctx) => route(req, env, ctx),
  async scheduled(controller, env, ctx): Promise<void> {
    await handleScheduled(controller, env, ctx);
  },
} satisfies ExportedHandler<Env>;
