// Lane C. Phone app API under /app/* (contracts/src/setup.ts APP_ROUTES), served outside Cloudflare Access.
// Auth: Authorization: Bearer <phoneToken> only, looked up by its hash (phones_token index) before any routing.
// X-Rig-Id from older apps is ignored. The phone → hub resolution (its Clicker, or "phone:<id>") happens per request,
// so attaching, moving or detaching a phone is a server-side change and the app never re-pairs.
import {
  type AppBridgeTokenResponse, AppTestTapRequest, AttachClickerRequest, HubError, type RigStatus, SetupProgressRequest,
} from "@esp-auto/contracts";
import { requirePhone } from "../auth.js";
import type { Env, Handler } from "../env.js";
import { hubFor } from "../hub/client.js";
import {
  attachPhone, detachPhone, hubOf, newClickerFor, recordSetup, Refused, rotateBridgeToken, servedPhone, touchPhone, useClickerFor,
} from "../phones/service.js";
import { body, json, noContent, hubErrorResponse } from "./router.js";

/** `you` (only on /app/* responses): the calling phone, so the app can tell whether its Clicker serves it. */
const withYou = (status: RigStatus, phoneId: string): RigStatus => ({ ...status, you: phoneId });

async function route(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const phone = await requirePhone(req, env);
  const { pathname } = new URL(req.url);
  const r = `${req.method} ${pathname}`;
  // The first authenticated request records `linked` (pushed live to the computer's Add phone sheet).
  if (r === "POST /app/setup-progress") {
    const input = await body(req, SetupProgressRequest);
    await touchPhone(env, phone);
    await recordSetup(env, phone, input);
    return noContent();
  }
  ctx.waitUntil(touchPhone(env, phone));

  if (r === "GET /app/status") return json(withYou(await hubOf(env, phone).status(), phone.id));
  if (r === "POST /app/attach") {
    const { clickerId } = await body(req, AttachClickerRequest);
    return json(withYou(await attachPhone(env, phone.id, clickerId), phone.id));
  }
  if (r === "POST /app/clickers") return json(await newClickerFor(env, phone, new URL(req.url).origin), 201);
  if (r === "POST /app/bridge-token") {
    const res: AppBridgeTokenResponse = { bridgeToken: await rotateBridgeToken(env, phone) };
    return json(res);
  }
  if (r === "POST /app/use-clicker" || r === "POST /app/use-board") return json(withYou(await useClickerFor(env, phone.id), phone.id));
  if (r === "POST /app/detach") return json(withYou(await detachPhone(env, phone.id), phone.id));
  if (r === "POST /app/test-tap") {
    const { x, y } = await body(req, AppTestTapRequest);
    const { clickerId } = await servedPhone(env, { phoneId: phone.id });
    const hub = hubFor(env, clickerId);
    // Setup must not interfere with a task: refuse while a run holds the Clicker (paused is refused by the hub).
    if ((await hub.status()).activeRunId) throw new HubError("busy", "a task is running with this Clicker");
    return json(await hub.sendCommand({ cmd: { op: "tap", x, y } }));
  }
  throw new HubError("not_found", r);
}

export const handleApp: Handler = async (req, env, ctx) => {
  try {
    return await route(req, env, ctx);
  } catch (e) {
    if (e instanceof Refused) return e.response();
    const res = hubErrorResponse(e);
    if (res) return res;
    throw e;
  }
};
