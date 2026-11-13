// Lane C. /internal/* (INTERNAL_TOKEN) except /internal/recipes.
import { ClipboardRequest, CommandInput, CreateApprovalRequest, type FrameOptions, HubError, type InternalFrameResponse, RunEvent } from "@esp-auto/contracts";
import { requireInternal } from "../auth.js";
import { getApproval, getRig, getRun, setRunStatus } from "../db.js";
import type { Env, Handler } from "../env.js";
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
  if ((p = match("/internal/rigs/:rigId/clipboard", pathname)) && m === "POST") {
    const { text } = await body(req, ClipboardRequest);
    await (await rigHub(env, p.rigId!)).setClipboard(text);
    return noContent();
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
