// Lane C. WS /ws/bridge?rig=ID and /ws/phone?rig=ID (Bearer rig token) → DeviceHub.
import { HubError } from "@esp-auto/contracts";
import { bearer, verifyRigToken } from "../auth.js";
import type { Env, Handler } from "../env.js";
import { hubFor } from "../hub/client.js";
import { RIG_HEADER, ROLE_HEADER, type SocketRole } from "../hub/DeviceHub.js";

/** Forwards a WebSocket upgrade to the rig's DeviceHub with the socket's role. */
export function forwardSocket(req: Request, env: Env, rigId: string, role: SocketRole): Promise<Response> {
  if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") throw new HubError("bad_request", "expected a WebSocket upgrade");
  const headers = new Headers(req.headers);
  headers.set(ROLE_HEADER, role);
  headers.set(RIG_HEADER, rigId);
  headers.delete("Authorization");
  return hubFor(env, rigId).fetch(new Request(req.url, { method: req.method, headers }));
}

export const handleWs: Handler = async (req, env) => {
  const url = new URL(req.url);
  const role = url.pathname === "/ws/bridge" ? "bridge" : url.pathname === "/ws/phone" ? "phone" : null;
  if (!role) throw new HubError("not_found", url.pathname);
  const rigId = url.searchParams.get("rig");
  const token = bearer(req);
  if (!rigId || !token || !(await verifyRigToken(env, rigId, role, token))) throw new HubError("unauthorized", `bad ${role} token`);
  return forwardSocket(req, env, rigId, role);
};
