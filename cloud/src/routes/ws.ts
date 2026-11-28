// Lane C. WS /ws/bridge?rig=ID (Bearer bridgeToken) → the Clicker's DeviceHub;
// WS /ws/phone (Bearer phoneToken; ?rig= from older apps is ignored) → the phone's current hub, resolved per connection
// (its Clicker, or "phone:<id>" with none), so attaching or moving a phone never needs a re-pair;
// WS /ws/runner (Bearer INTERNAL_TOKEN) → AgentRunner (the local agent runner, contracts/src/runner.ts).
import { HubError, RUNNER_DO_NAME } from "@phonepilot/contracts";
import { bearer, phoneForToken, requireInternal, verifyRigToken } from "../auth.js";
import { hubIdOf } from "../db.js";
import type { Env, Handler } from "../env.js";
import { hubFor } from "../hub/client.js";
import { touchPhone } from "../phones/service.js";
import { PHONE_HEADER, RIG_HEADER, ROLE_HEADER, type SocketRole } from "../hub/DeviceHub.js";

/** Forwards a WebSocket upgrade to a DeviceHub with the socket's role (and, for a phone or a phone's UI socket, which phone). */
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

export const handleWs: Handler = async (req, env, ctx) => {
  const url = new URL(req.url);
  if (url.pathname === "/ws/runner") return runnerSocket(req, env);
  const token = bearer(req);
  if (url.pathname === "/ws/phone") {
    const phone = token ? await phoneForToken(env, token) : null;
    if (!phone) throw new HubError("unauthorized", "bad phone token");
    ctx.waitUntil(touchPhone(env, phone));
    return forwardSocket(req, env, hubIdOf(phone), "phone", phone.id);
  }
  if (url.pathname !== "/ws/bridge") throw new HubError("not_found", url.pathname);
  const rigId = url.searchParams.get("rig");
  if (!rigId || !token || !(await verifyRigToken(env, rigId, "bridge", token))) throw new HubError("unauthorized", "bad bridge token");
  return forwardSocket(req, env, rigId, "bridge");
};
