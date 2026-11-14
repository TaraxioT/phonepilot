// Lane C. WS /ws/bridge?rig=ID and /ws/phone?rig=ID (Bearer rig token) → DeviceHub;
// WS /ws/runner (Bearer INTERNAL_TOKEN) → AgentRunner (the local agent runner, contracts/src/runner.ts).
import { HubError, RUNNER_DO_NAME } from "@esp-auto/contracts";
import { bearer, phoneIdForToken, requireInternal, verifyRigToken } from "../auth.js";
import type { Env, Handler } from "../env.js";
import { hubFor } from "../hub/client.js";
import { PHONE_HEADER, RIG_HEADER, ROLE_HEADER, type SocketRole } from "../hub/DeviceHub.js";

/** Forwards a WebSocket upgrade to the rig's DeviceHub with the socket's role (and, for a phone, which phone it is). */
export function forwardSocket(req: Request, env: Env, rigId: string, role: SocketRole, phoneId?: string): Promise<Response> {
  if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") throw new HubError("bad_request", "expected a WebSocket upgrade");
  const headers = new Headers(req.headers);
  headers.set(ROLE_HEADER, role);
  headers.set(RIG_HEADER, rigId);
  if (phoneId) headers.set(PHONE_HEADER, phoneId);
  else headers.delete(PHONE_HEADER);
  headers.delete("Authorization");
  return hubFor(env, rigId).fetch(new Request(req.url, { method: req.method, headers }));
}

/** The local runner's socket: INTERNAL_TOKEN only, forwarded without it to the single AgentRunner DO. */
async function runnerSocket(req: Request, env: Env): Promise<Response> {
  await requireInternal(req, env);
  if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") throw new HubError("bad_request", "expected a WebSocket upgrade");
  const headers = new Headers(req.headers);
  headers.delete("Authorization");
  return env.AGENT_RUNNER.getByName(RUNNER_DO_NAME).fetch(new Request(req.url, { method: req.method, headers }));
}

export const handleWs: Handler = async (req, env) => {
  const url = new URL(req.url);
  if (url.pathname === "/ws/runner") return runnerSocket(req, env);
  const role = url.pathname === "/ws/bridge" ? "bridge" : url.pathname === "/ws/phone" ? "phone" : null;
  if (!role) throw new HubError("not_found", url.pathname);
  const rigId = url.searchParams.get("rig");
  const token = bearer(req);
  if (!rigId || !token) throw new HubError("unauthorized", `bad ${role} token`);
  if (role === "phone") {
    const phoneId = await phoneIdForToken(env, rigId, token);
    if (!phoneId) throw new HubError("unauthorized", "bad phone token");
    return forwardSocket(req, env, rigId, role, phoneId);
  }
  if (!(await verifyRigToken(env, rigId, role, token))) throw new HubError("unauthorized", `bad ${role} token`);
  return forwardSocket(req, env, rigId, role);
};
