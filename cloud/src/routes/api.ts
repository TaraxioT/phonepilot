// Lane C. Public /api/* (Cloudflare Access) except /api/recipes*.
import { CreateRigRequest, type CreateRigResponse, HubError, type RigListResponse, type RigStatus } from "@esp-auto/contracts";
import { newToken, requireAccess, sha256Hex } from "../auth.js";
import { getRig, insertRig, listRigs, newId } from "../db.js";
import type { Env, Handler } from "../env.js";
import { body, json, match } from "./router.js";
import { forwardSocket } from "./ws.js";

export const offlineStatus = (rigId: string): RigStatus => ({ rigId, paused: false, activeRunId: null,
  bridge: { online: false, bleConnected: false, lastSeen: null }, phone: { online: false, lastSeen: null } });

export function phonePairingUri(origin: string, rigId: string, phoneToken: string): string {
  return `phonebridge://pair?u=${encodeURIComponent(origin)}&r=${encodeURIComponent(rigId)}&t=${encodeURIComponent(phoneToken)}`;
}

async function createRig(req: Request, env: Env): Promise<Response> {
  const { name, platform } = await body(req, CreateRigRequest);
  const rigId = newId();
  const bridgeToken = newToken();
  const phoneToken = newToken();
  await insertRig(env.DB, { id: rigId, name, platform, createdAt: Date.now(),
    bridgeTokenHash: await sha256Hex(bridgeToken), phoneTokenHash: await sha256Hex(phoneToken) });
  const res: CreateRigResponse = { rigId, bridgeToken, phoneToken, phonePairingUri: phonePairingUri(new URL(req.url).origin, rigId, phoneToken) };
  return json(res, 201);
}

async function getRigs(env: Env): Promise<Response> {
  const rigs = await listRigs(env.DB);
  const res: RigListResponse = { rigs: rigs.map((r) => ({ ...r, status: offlineStatus(r.id) })) };
  return json(res);
}

export const handleApi: Handler = async (req, env) => {
  await requireAccess(req, env);
  const { pathname } = new URL(req.url);
  const m = req.method;
  if (pathname === "/api/rigs" && m === "GET") return getRigs(env);
  if (pathname === "/api/rigs" && m === "POST") return createRig(req, env);
  let p;
  if ((p = match("/api/rigs/:rigId/ws", pathname)) && m === "GET") {
    if (!(await getRig(env.DB, p.rigId!))) throw new HubError("not_found", "rig");
    return forwardSocket(req, env, p.rigId!, "ui");
  }
  throw new HubError("not_found", `${m} ${pathname}`);
};
