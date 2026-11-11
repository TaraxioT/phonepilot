// Lane C. Public /api/* (Cloudflare Access) except /api/recipes*.
import { ApprovalDecision, ApprovalState, CreateRigRequest, type CreateRigResponse, HubError, type RigListResponse, type RigStatus } from "@esp-auto/contracts";
import { newToken, requireAccess, sha256Hex } from "../auth.js";
import { getApproval, getRig, insertRig, listApprovals, listRigs, newId } from "../db.js";
import { hubFor } from "../hub/client.js";
import type { Env, Handler } from "../env.js";
import { body, conflict, json, match } from "./router.js";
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
  if (pathname === "/api/approvals" && m === "GET") {
    const raw = new URL(req.url).searchParams.get("status");
    const status = raw === null ? undefined : ApprovalState.safeParse(raw);
    if (status && !status.success) throw new HubError("bad_request", "unknown status");
    return json({ approvals: await listApprovals(env.DB, status?.data) });
  }
  if ((p = match("/api/approvals/:id", pathname)) && m === "POST") {
    const { decision } = await body(req, ApprovalDecision);
    const approval = await getApproval(env.DB, p.id!);
    if (!approval) throw new HubError("not_found", `approval ${p.id}`);
    const res = await hubFor(env, approval.rigId).decideApproval(approval.id, decision);
    if (!res.ok) return conflict(`approval is already ${res.status}`);
    return json(await getApproval(env.DB, approval.id));
  }
  throw new HubError("not_found", `${m} ${pathname}`);
};
