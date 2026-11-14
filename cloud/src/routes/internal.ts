// Lane C. /internal/* (INTERNAL_TOKEN) except /internal/recipes.
import { SetActivePhoneRequest,
  ClipboardRequest, CommandInput, CreateApprovalRequest, type FrameOptions, HubError, type InternalFrameResponse, LaunchAppRequest,
  type LaunchAppResponse, RunEvent, type SaveScreenshotResponse, TreeOptions,
} from "@esp-auto/contracts";
import { requireInternal } from "../auth.js";
import { getApproval, getRig, getRun, setRunStatus } from "../db.js";
import type { Env, Handler } from "../env.js";
import { WaitOptions } from "../hub/DeviceHub.js";
import { hubFor } from "../hub/client.js";
import { encodeBase64, frameMeta } from "../hub/frames.js";
import { body, json, match, noContent } from "./router.js";

async function rigHub(env: Env, rigId: string) {
  if (!(await getRig(env.DB, rigId))) throw new HubError("not_found", `rig ${rigId}`);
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

export const handleInternal: Handler = async (req, env) => {
  await requireInternal(req, env);
  const { pathname } = new URL(req.url);
  const m = req.method;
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
    return json(await (await rigHub(env, p.rigId!)).setActivePhone(phoneId));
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
};
