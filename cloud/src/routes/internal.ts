// Lane C. /internal/* (Bearer INTERNAL_TOKEN) except /internal/recipes.
//
// Used by the local agent runner (rigId = the Clicker hub a run holds; contracts/src/api.ts route table):
//   POST /internal/rigs/:rigId/{commands,frame,tree,wait,screenshot,launch,clipboard,active-phone} · GET /internal/rigs/:rigId/status
//   POST /internal/approvals · GET /internal/approvals/:id?waitMs= · POST /internal/runs/:runId/events
//
// Phones-first mirrors of the website routes, for automation and the live smoke test (cloud/scripts/smoke-live.mjs).
// They behave exactly like their /api/* twins, only the auth differs:
//   POST   /internal/phones {name?}                    → CreatePhoneResponse (201; pairing link #p=<phoneId>&t=<token>)
//   GET    /internal/phones/:phoneId                   → PhoneSummary
//   DELETE /internal/phones/:phoneId                   → 204 (409 busy during its run; its token stops working)
//   POST   /internal/phones/:phoneId/attach {clickerId} → PhoneSummary (attach "pending" until Bluetooth connects)
//   POST   /internal/phones/:phoneId/use-clicker       → PhoneSummary ("Use it here"; 409 conflict "Update the Clicker…")
//   POST   /internal/phones/:phoneId/detach            → PhoneSummary
//   POST   /internal/runs {phoneId, prompt}            → StartRunResponse (201; 409 needs_clicker without a serving Clicker)
//   GET    /internal/clickers                          → ClickerListResponse
import {
  AttachClickerRequest, type ClickerListResponse, ClipboardRequest, CommandInput, CreateApprovalRequest, CreatePhoneRequest, type FrameOptions,
  HubError, type InternalFrameResponse, LaunchAppRequest, type LaunchAppResponse, RunEvent, type SaveScreenshotResponse, SetActivePhoneRequest,
  StartRunRequest, TreeOptions,
} from "@esp-auto/contracts";
import { requireInternal } from "../auth.js";
import { getApproval, getRig, getRun, setRunStatus } from "../db.js";
import type { Env, Handler } from "../env.js";
import { WaitOptions } from "../hub/DeviceHub.js";
import { hubFor } from "../hub/client.js";
import { encodeBase64, frameMeta } from "../hub/frames.js";
import {
  attachPhone, clickerSummaries, createPhone, deletePhone, detachPhone, phoneSummary, Refused, useClickerFor,
} from "../phones/service.js";
import { startRunFor } from "./api.js";
import { body, conflict, json, match, noContent, optionalBody, hubErrorResponse } from "./router.js";

async function rigHub(env: Env, rigId: string) {
  if (!(await getRig(env.DB, rigId))) throw new HubError("not_found", "That Clicker isn't in your account any more.");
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
    if (p.action === "attach") await attachPhone(env, phoneId, (await body(req, AttachClickerRequest)).clickerId);
    else if (p.action === "use-clicker") await useClickerFor(env, phoneId);
    else if (p.action === "detach") await detachPhone(env, phoneId);
    else return null;
    return json(await phoneSummary(env, phoneId));
  }
  return null;
}

export const handleInternal: Handler = async (req, env) => {
  await requireInternal(req, env);
  try {
    return await route(req, env);
  } catch (e) {
    if (e instanceof Refused) return e.response();
    const res = hubErrorResponse(e);
    if (res) return res;
    throw e;
  }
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
    const res = await (await rigHub(env, p.rigId!)).useClicker(phoneId);
    return res.ok ? json(res.status) : conflict(res.conflict);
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
