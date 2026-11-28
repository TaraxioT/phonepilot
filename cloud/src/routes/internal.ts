// Lane C. /internal/* (Bearer INTERNAL_TOKEN) except /internal/recipes.
//
// Used by the local agent runner (rigId = the Clicker hub a run holds; contracts/src/api.ts route table):
//   POST /internal/rigs/:rigId/{commands,frame,tree,wait,screenshot,launch,clipboard,active-phone} · GET /internal/rigs/:rigId/status
//   POST /internal/approvals · GET /internal/approvals/:id?waitMs= · POST /internal/runs/:runId/events
//   POST /internal/rigs/:rigId/wake {runId?, unlock?} → RigStatus (a bring-up of the served phone; the AI's wake_phone)
//   POST /internal/rigs/:rigId/unlock {runId?}        → RigStatus (type the unlock code now; the AI's unlock_phone)
//   Both are the AI's: refused with `paused` while the AI is stopped on the hub (the owner's /api/phones twins are not).
// Every /internal/rigs/:rigId/* answer to a request that carried runId (JSON body field, or ?runId= on a GET) carries
// USER_ACTIONS_HEADER when the person used the phone during that task since the AI's last request (then forgotten).
// set_secret / type_secret are refused (bad_request) on /commands, like every generic command route.
//
// Phones-first mirrors of the website routes, for automation and the live smoke test (cloud/scripts/smoke-live.mjs).
// They behave exactly like their /api/* twins, only the auth differs:
//   POST   /internal/phones {name?}                    → CreatePhoneResponse (201; pairing link #p=<phoneId>&t=<token>)
//   GET    /internal/phones/:phoneId                   → PhoneSummary
//   DELETE /internal/phones/:phoneId                   → 204 (409 busy during its run; its token stops working)
//   POST   /internal/phones/:phoneId/attach {clickerId} → PhoneSummary (attach "pending" until Bluetooth connects)
//   POST   /internal/phones/:phoneId/use-clicker       → PhoneSummary ("Use it here"; 409 conflict "Update the Clicker…")
//   POST   /internal/phones/:phoneId/detach            → PhoneSummary
//   POST   /internal/phones/:phoneId/clickers          → AppNewClickerResponse (201; same reuse rule as /app/clickers)
//   POST   /internal/phones/:phoneId/bridge-token      → AppBridgeTokenResponse (409 needs_clicker without a Clicker)
//   POST   /internal/runs {phoneId, prompt}            → StartRunResponse (201; 409 needs_clicker without a serving Clicker)
//   GET    /internal/clickers                          → ClickerListResponse
//   POST   /internal/phones/:phoneId/{command,live-frame,wake,lock,learn-share} → as /api/phones/:phoneId/* (the person's
//          command, the fast live frame as image/jpeg, the owner's wake {unlock?}, lock, learn-share {x?, y?}); added for
//          the first hardware test, so automation can do what the website's buttons do.
import {
  type AppBridgeTokenResponse, AttachClickerRequest, type ClickerListResponse, ClipboardRequest, CommandInput, CreateApprovalRequest, CreatePhoneRequest, type FrameOptions,
  HubError, type InternalFrameResponse, LaunchAppRequest, type LaunchAppResponse, RunEvent, type SaveScreenshotResponse, SetActivePhoneRequest,
  StartRunRequest, TreeOptions, USER_ACTIONS_HEADER, WakePhoneRequest,
} from "@phonepilot/contracts";
import { requireInternal } from "../auth.js";
import { getApproval, getRig, getRun, setRunStatus } from "../db.js";
import type { Env, Handler } from "../env.js";
import { WaitOptions } from "../hub/DeviceHub.js";
import { hubFor } from "../hub/client.js";
import { userActionsHeader } from "../hub/unattended.js";
import { encodeBase64, frameMeta } from "../hub/frames.js";
import {
  attachPhone, busyAs409, clickerSummaries, createPhone, deletePhone, detachPhone, newClickerFor, phoneOr404, phoneSummary, Refused,
  rotateBridgeToken, useClickerFor,
} from "../phones/service.js";
import { startRunFor } from "./api.js";
import { handlePhoneRoutes } from "./phones.js";
import { body, conflict, json, match, noContent, optionalBody, hubErrorResponse } from "./router.js";

async function rigHub(env: Env, rigId: string) {
  if (!(await getRig(env.DB, rigId))) throw new HubError("not_found", "That Phonepilot Keyboard isn't in your account any more.");
  return hubFor(env, rigId);
}

/** FrameOptions & { runId? }; the DeviceHub validates the options themselves. */
const frameInput = {
  safeParse(x: unknown) {
    return typeof x === "object" && x !== null && !Array.isArray(x)
      ? { success: true as const, data: x as Partial<FrameOptions> & { runId?: string } }
      : { success: false as const, error: { issues: [{ path: [], message: "expected an object" }] } };
  },
};

/** CommandInput's optional runId, reused so this file needs no direct zod import. */
const runId = CommandInput.shape.runId;
/** POST /internal/rigs/:rigId/tree: TreeOptions & { runId? }. */
const TreeBody = TreeOptions.extend({ runId });
/** POST /internal/rigs/:rigId/wait: WaitTextInput (WaitRequest's fields and limits, plus runId). */
const WaitBody = WaitOptions.extend({ runId });
/** POST /internal/rigs/:rigId/screenshot: { runId? }. */
const ScreenshotBody = CommandInput.pick({ runId: true });

/** The website's phone buttons mirrored as they are (handlePhoneRoutes), only the auth differs. */
const WEBSITE_TWINS = new Set(["command", "live-frame", "wake", "lock", "learn-share"]);

/** The phones-first mirrors listed at the top; null when the request is not one of them. */
async function phoneMirrors(req: Request, env: Env, pathname: string): Promise<Response | null> {
  const m = req.method;
  if (pathname === "/internal/clickers" && m === "GET") {
    const res: ClickerListResponse = { clickers: await clickerSummaries(env) };
    return json(res);
  }
  if (pathname === "/internal/phones" && m === "POST") {
    const { name } = await optionalBody(req, CreatePhoneRequest);
    return json(await createPhone(env, new URL(req.url).origin, name), 201);
  }
  if (pathname === "/internal/runs" && m === "POST") {
    const { phoneId, rigId, prompt } = await body(req, StartRunRequest);
    return startRunFor(env, { phoneId, rigId }, prompt);
  }
  let p;
  if ((p = match("/internal/phones/:phoneId", pathname))) {
    if (m === "GET") return json(await phoneSummary(env, p.phoneId!));
    if (m === "DELETE") {
      await deletePhone(env, p.phoneId!);
      return noContent();
    }
    return null;
  }
  if ((p = match("/internal/phones/:phoneId/:action", pathname)) && m === "POST") {
    const phoneId = p.phoneId!;
    if (WEBSITE_TWINS.has(p.action!)) return handlePhoneRoutes(req, env, `/api/phones/${phoneId}/${p.action}`);
    if (p.action === "clickers") return json(await newClickerFor(env, await phoneOr404(env, phoneId), new URL(req.url).origin), 201);
    if (p.action === "bridge-token") {
      const res: AppBridgeTokenResponse = { bridgeToken: await rotateBridgeToken(env, await phoneOr404(env, phoneId)) };
      return json(res);
    }
    if (p.action === "attach") await attachPhone(env, phoneId, (await body(req, AttachClickerRequest)).clickerId);
    else if (p.action === "use-clicker") await useClickerFor(env, phoneId);
    else if (p.action === "detach") await detachPhone(env, phoneId);
    else return null;
    return json(await phoneSummary(env, phoneId));
  }
  return null;
}

/** POST /internal/rigs/:rigId/wake: { runId?, unlock? }. */
const WakeBody = WakePhoneRequest.extend({ runId });

/** The rig and run of a /internal/rigs/:rigId/* request that carried runId (body field or ?runId=), else null. */
async function rigRun(req: Request, pathname: string): Promise<{ rigId: string; runId: string } | null> {
  const p = match("/internal/rigs/:rigId/:action", pathname);
  if (!p) return null;
  let id: unknown = new URL(req.url).searchParams.get("runId");
  if (!id && req.method !== "GET" && req.method !== "HEAD") {
    try {
      const raw: unknown = await req.clone().json();
      if (typeof raw === "object" && raw !== null) id = (raw as { runId?: unknown }).runId;
    } catch { /* not JSON: the route answers 400 */ }
  }
  return typeof id === "string" && id ? { rigId: p.rigId!, runId: id } : null;
}

/**
 * Adds USER_ACTIONS_HEADER when the person did something during the run since the AI's last request; the oldest actions
 * are dropped when the header would pass USER_ACTIONS_HEADER_MAX.
 */
async function withUserActions(env: Env, rr: { rigId: string; runId: string }, res: Response): Promise<Response> {
  if (res.status === 404 || res.status === 401) return res;
  const actions = await hubFor(env, rr.rigId).takeUserActions(rr.runId).catch((e: unknown) => {
    console.warn(`rig ${rr.rigId}: user actions not read`, e);
    return null;
  });
  const value = actions ? userActionsHeader(actions.actions) : null;
  if (!value) return res;
  const out = new Response(res.body, res);
  out.headers.set(USER_ACTIONS_HEADER, value);
  return out;
}

export const handleInternal: Handler = async (req, env) => {
  await requireInternal(req, env);
  const rr = await rigRun(req, new URL(req.url).pathname);
  let res: Response;
  try {
    res = await route(req, env);
  } catch (e) {
    if (e instanceof Refused) res = e.response();
    else {
      const r = hubErrorResponse(e);
      if (!r) throw e;
      res = r;
    }
  }
  return rr ? withUserActions(env, rr, res) : res;
};

async function route(req: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(req.url);
  const m = req.method;
  const mirrored = await phoneMirrors(req, env, pathname);
  if (mirrored) return mirrored;
  let p;
  if ((p = match("/internal/rigs/:rigId/commands", pathname)) && m === "POST") {
    const input = await body(req, CommandInput);
    return json(await (await rigHub(env, p.rigId!)).sendCommand(input));
  }
  if ((p = match("/internal/rigs/:rigId/frame", pathname)) && m === "POST") {
    const opts = await body(req, frameInput);
    const frame = await (await rigHub(env, p.rigId!)).getFrame(opts);
    const res: InternalFrameResponse = { frame: frameMeta(frame), jpegB64: encodeBase64(frame.jpeg) };
    return json(res);
  }
  // tree / wait / screenshot / launch hold the request open while the DO waits on the phone (a wait can take 60 s + settle);
  // Workers don't cap wall time while a request awaits a DO RPC, and nothing here adds a timeout of its own.
  if ((p = match("/internal/rigs/:rigId/tree", pathname)) && m === "POST") {
    const opts = await body(req, TreeBody);
    return json(await (await rigHub(env, p.rigId!)).getTree(opts));
  }
  if ((p = match("/internal/rigs/:rigId/wait", pathname)) && m === "POST") {
    const input = await body(req, WaitBody);
    return json(await (await rigHub(env, p.rigId!)).waitText(input));
  }
  if ((p = match("/internal/rigs/:rigId/screenshot", pathname)) && m === "POST") {
    const input = await body(req, ScreenshotBody);
    const res: SaveScreenshotResponse = await (await rigHub(env, p.rigId!)).saveScreenshot(input);
    return json(res);
  }
  if ((p = match("/internal/rigs/:rigId/launch", pathname)) && m === "POST") {
    const input = await body(req, LaunchAppRequest);
    const res: LaunchAppResponse = await (await rigHub(env, p.rigId!)).launchApp(input);
    return json(res);
  }
  if ((p = match("/internal/rigs/:rigId/clipboard", pathname)) && m === "POST") {
    const { text } = await body(req, ClipboardRequest);
    await (await rigHub(env, p.rigId!)).setClipboard(text);
    return noContent();
  }
  if ((p = match("/internal/rigs/:rigId/active-phone", pathname)) && m === "POST") {
    const { phoneId } = await body(req, SetActivePhoneRequest);
    const hub = await rigHub(env, p.rigId!);
    let res;
    try {
      res = await hub.useClicker(phoneId);
    } catch (e) {
      throw busyAs409(e); // 409 busy during a run, like /api/rigs/:rigId/active-phone
    }
    return res.ok ? json(res.status) : conflict(res.conflict);
  }
  if ((p = match("/internal/rigs/:rigId/wake", pathname)) && m === "POST") {
    // The AI's wake: refused (paused) while the AI is stopped on this hub.
    const { unlock } = await optionalBody(req, WakeBody);
    return json(await (await rigHub(env, p.rigId!)).wakePhone(undefined, { unlock }, "ai"));
  }
  if ((p = match("/internal/rigs/:rigId/unlock", pathname)) && m === "POST") {
    await optionalBody(req, CommandInput.pick({ runId: true }));
    return json(await (await rigHub(env, p.rigId!)).unlockPhone(undefined, "ai"));
  }
  if ((p = match("/internal/rigs/:rigId/status", pathname)) && m === "GET") {
    return json(await (await rigHub(env, p.rigId!)).status());
  }
  if (pathname === "/internal/approvals" && m === "POST") {
    const input = await body(req, CreateApprovalRequest);
    return json(await (await rigHub(env, input.rigId)).createApproval(input), 201);
  }
  if ((p = match("/internal/approvals/:id", pathname)) && m === "GET") {
    const approval = await getApproval(env.DB, p.id!);
    if (!approval) throw new HubError("not_found", `approval ${p.id}`);
    const raw = new URL(req.url).searchParams.get("waitMs");
    const waitMs = raw === null ? undefined : Number(raw);
    if (waitMs !== undefined && !(Number.isFinite(waitMs) && waitMs >= 0)) throw new HubError("bad_request", "waitMs must be a number >= 0");
    return json(await hubFor(env, approval.rigId).waitApproval(approval.id, waitMs));
  }
  if ((p = match("/internal/runs/:runId/events", pathname)) && m === "POST") {
    const event = await body(req, RunEvent);
    const run = await getRun(env.DB, p.runId!);
    if (!run) throw new HubError("not_found", `run ${p.runId}`);
    const hub = hubFor(env, run.rigId);
    if (event.type === "done") {
      // The run's end sticks and the rig is freed even if storing the event fails.
      try {
        await hub.appendRunEvent(run.id, event);
      } finally {
        try {
          await setRunStatus(env.DB, run.id, event.outcome, event.summary);
        } finally {
          await hub.releaseRun(run.id);
        }
      }
      return noContent();
    }
    await hub.appendRunEvent(run.id, event);
    // The run owner reports progress through events; mirror them onto the run row.
    if (event.type === "status") await setRunStatus(env.DB, run.id, event.status);
    return noContent();
  }
  throw new HubError("not_found", `${m} ${pathname}`);
}
