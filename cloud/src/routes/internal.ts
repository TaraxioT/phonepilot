// Lane C. /internal/* (INTERNAL_TOKEN) except /internal/recipes.
import { ClipboardRequest, CommandInput, type FrameOptions, HubError, type InternalFrameResponse } from "@esp-auto/contracts";
import { requireInternal } from "../auth.js";
import { getRig } from "../db.js";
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
  throw new HubError("not_found", `${m} ${pathname}`);
};
