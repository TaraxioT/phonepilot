// Lane C. /internal/* (INTERNAL_TOKEN) except /internal/recipes.
import { CommandInput, HubError } from "@esp-auto/contracts";
import { requireInternal } from "../auth.js";
import { getRig } from "../db.js";
import type { Env, Handler } from "../env.js";
import { hubFor } from "../hub/client.js";
import { body, json, match } from "./router.js";

async function rigHub(env: Env, rigId: string) {
  if (!(await getRig(env.DB, rigId))) throw new HubError("not_found", `rig ${rigId}`);
  return hubFor(env, rigId);
}

export const handleInternal: Handler = async (req, env) => {
  await requireInternal(req, env);
  const { pathname } = new URL(req.url);
  const m = req.method;
  let p;
  if ((p = match("/internal/rigs/:rigId/commands", pathname)) && m === "POST") {
    const input = await body(req, CommandInput);
    return json(await (await rigHub(env, p.rigId!)).sendCommand(input));
  }
  if ((p = match("/internal/rigs/:rigId/status", pathname)) && m === "GET") {
    return json(await (await rigHub(env, p.rigId!)).status());
  }
  throw new HubError("not_found", `${m} ${pathname}`);
};
