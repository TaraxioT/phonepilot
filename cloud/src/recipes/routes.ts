// Lane R. /api/recipes*, /hooks/*, /internal/recipes.
import {
  HookRunRequest, HubError, hubErrorCode, RecipeDraft, type RecipeListResponse, type RecipeSummary, RunRecipeRequest, type SaveRecipeResponse, SaveRecipeRequest, ScheduleRequest,
  type StartRunResponse, type WebhookTokenResponse,
} from "@esp-auto/contracts";
import { bearer, newToken, requireAccess, requireInternal, safeEqual, sha256Hex } from "../auth.js";
import { getClicker, getPhone, hubIdOf, listPhones, type PhoneRow } from "../db.js";
import type { Env, Handler } from "../env.js";
import { phoneOr404 } from "../phones/service.js";
import { body, conflict, hubErrorResponse, json, match } from "../routes/router.js";
import { nextCronTime } from "./cron.js";
import { paramsProblem, RecipeConflict, startRecipeRun } from "./runs.js";
import {
  addDraftVersion, createRecipe, deleteSchedule, getRecipe, getRecipeDetail, getRecipeRow, getRecipeSummary, getSchedule,
  listRecipeSummaries, promoteVersion, setWebhookTokenHash, upsertSchedule,
} from "./store.js";

const notFound = (what: string): never => {
  throw new HubError("not_found", what);
};

async function summaryOr404(env: Env, id: string): Promise<RecipeSummary> {
  return (await getRecipeSummary(env.DB, id)) ?? notFound("That routine isn't there any more.");
}

async function putVersion(req: Request, env: Env, id: string): Promise<Response> {
  const draft = await body(req, RecipeDraft);
  const row = (await getRecipeRow(env.DB, id)) ?? notFound("That routine isn't there any more.");
  if (draft.platform !== row.platform) throw new HubError("bad_request", `This routine is for ${row.platform === "ios" ? "an iPhone" : "an Android phone"}.`);
  const version = (await addDraftVersion(env.DB, id, draft, "user")) ?? notFound("That routine isn't there any more.");
  return json({ recipeId: id, version } satisfies SaveRecipeResponse);
}

/** The phone a schedule targets: phoneId, or (legacy rigId) the phone that Clicker serves now. */
async function schedulePhone(env: Env, s: { phoneId?: string | undefined; rigId?: string | undefined }): Promise<PhoneRow> {
  if (s.phoneId) return phoneOr404(env, s.phoneId);
  const clicker = (await getClicker(env.DB, s.rigId ?? "")) ?? notFound(`rig ${s.rigId}`);
  const phone = clicker.activePhoneId ? await getPhone(env.DB, clicker.activePhoneId) : null;
  if (!phone) throw new HubError("needs_clicker", "No phone is using this Clicker. Pick the phone the routine runs on.");
  return phone;
}

async function putSchedule(req: Request, env: Env, id: string): Promise<Response> {
  const s = await body(req, ScheduleRequest);
  const row = (await getRecipeRow(env.DB, id)) ?? notFound("That routine isn't there any more.");
  if (s.cron === null) {
    await deleteSchedule(env.DB, id);
    return json(await summaryOr404(env, id));
  }
  let next: number;
  try {
    next = nextCronTime(s.cron, Date.now());
  } catch (e) {
    throw new HubError("bad_request", e instanceof Error ? e.message : "That schedule isn't valid.");
  }
  const phone = await schedulePhone(env, s);
  if (phone.platform !== row.platform) throw new HubError("bad_request", `This routine is for ${row.platform === "ios" ? "an iPhone" : "an Android phone"}, but ${phone.name} is ${phone.platform === "ios" ? "an iPhone" : "an Android phone"}.`);
  if (row.active_version !== null) {
    const active = await getRecipe(env.DB, id, row.active_version);
    const problem = active && paramsProblem(active, s.params);
    if (problem) throw new HubError("bad_request", problem);
  }
  await upsertSchedule(env.DB, id, { cron: s.cron.trim(), rigId: hubIdOf(phone), phoneId: phone.id, params: s.params }, next);
  return json(await summaryOr404(env, id));
}

async function api(req: Request, env: Env, pathname: string): Promise<Response> {
  await requireAccess(req, env);
  const m = req.method;
  let p;
  if (pathname === "/api/recipes") {
    if (m === "GET") return json({ recipes: await listRecipeSummaries(env.DB) } satisfies RecipeListResponse);
    if (m === "POST") return json((await createRecipe(env.DB, await body(req, RecipeDraft), "user")) satisfies SaveRecipeResponse, 201);
  } else if ((p = match("/api/recipes/:id", pathname))) {
    if (m === "GET") return json((await getRecipeDetail(env.DB, p.id!)) ?? notFound("That routine isn't there any more."));
    if (m === "PUT") return putVersion(req, env, p.id!);
  } else if ((p = match("/api/recipes/:id/versions/:v/promote", pathname)) && m === "POST") {
    const v = Number(p.v);
    if (!Number.isInteger(v) || !(await promoteVersion(env.DB, p.id!, v))) notFound("That version of the routine isn't there any more.");
    return json(await summaryOr404(env, p.id!));
  } else if ((p = match("/api/recipes/:id/run", pathname)) && m === "POST") {
    const { phoneId, rigId, params } = await body(req, RunRecipeRequest);
    const res: StartRunResponse = await startRecipeRun(env, { phoneId, rigId, recipeId: p.id!, params, trigger: "manual" });
    return json(res, 202);
  } else if ((p = match("/api/recipes/:id/schedule", pathname)) && m === "PUT") {
    return putSchedule(req, env, p.id!);
  } else if ((p = match("/api/recipes/:id/webhook-token", pathname)) && m === "POST") {
    (await getRecipeRow(env.DB, p.id!)) ?? notFound("That routine isn't there any more.");
    const token = newToken();
    await setWebhookTokenHash(env.DB, p.id!, await sha256Hex(token));
    return json({ token } satisfies WebhookTokenResponse, 201);
  }
  return notFound(`${m} ${pathname}`);
}

async function hook(req: Request, env: Env, pathname: string): Promise<Response> {
  const p = match("/hooks/recipes/:id/run", pathname);
  if (!p || req.method !== "POST") return notFound(`${req.method} ${pathname}`);
  const token = bearer(req);
  const row = await getRecipeRow(env.DB, p.id!);
  // Same 401 for a missing recipe, no token set, or a wrong token, so the hook doesn't reveal which recipes exist.
  if (!token || !row?.webhook_token_hash || !(await safeEqual(await sha256Hex(token), row.webhook_token_hash))) {
    throw new HubError("unauthorized", "The webhook link is wrong or was reset.");
  }
  const { phoneId: given, rigId, params } = await body(req, HookRunRequest);
  // The phone: given (phoneId, or legacy rigId → that Clicker's served phone), else the schedule's phone, else the
  // routine's default phone, else the only phone of the routine's kind.
  let phoneId = given;
  if (!phoneId && !rigId) {
    phoneId = (await getSchedule(env.DB, row.id))?.phoneId ?? undefined;
    if (!phoneId && row.phone_id && (await getPhone(env.DB, row.phone_id))) phoneId = row.phone_id;
    if (!phoneId) {
      const candidates = (await listPhones(env.DB)).filter((p) => p.platform === row.platform);
      if (candidates.length !== 1) throw new HubError("bad_request", "Choose which phone the routine runs on.");
      phoneId = candidates[0]!.id;
    }
  }
  const res: StartRunResponse = await startRecipeRun(env, { phoneId, rigId, recipeId: row.id, params, trigger: "webhook" });
  return json(res, 202);
}

async function internal(req: Request, env: Env, pathname: string): Promise<Response> {
  await requireInternal(req, env);
  if (pathname !== "/internal/recipes" || req.method !== "POST") return notFound(`${req.method} ${pathname}`);
  const { draft, recipeId } = await body(req, SaveRecipeRequest);
  if (!recipeId) return json((await createRecipe(env.DB, draft, "agent")) satisfies SaveRecipeResponse, 201);
  const row = (await getRecipeRow(env.DB, recipeId)) ?? notFound("That routine isn't there any more.");
  if (draft.platform !== row.platform) throw new HubError("bad_request", `This routine is for ${row.platform === "ios" ? "an iPhone" : "an Android phone"}.`);
  const version = (await addDraftVersion(env.DB, recipeId, draft, "agent")) ?? notFound("That routine isn't there any more.");
  return json({ recipeId, version } satisfies SaveRecipeResponse, 201);
}

export const handleRecipes: Handler = async (req, env) => {
  const { pathname } = new URL(req.url);
  try {
    if (pathname.startsWith("/hooks/")) return await hook(req, env, pathname);
    if (pathname.startsWith("/internal/")) return await internal(req, env, pathname);
    return await api(req, env, pathname);
  } catch (e) {
    if (e instanceof RecipeConflict) return conflict(e.message);
    // needs_clicker and friends carry a sentence for people; keep it free of the "<code>: " prefix.
    if (hubErrorCode(e) === "needs_clicker") return hubErrorResponse(e)!;
    throw e;
  }
};
