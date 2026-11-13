// Lane C (C6). Phone app API under /app/* (contracts/src/setup.ts APP_ROUTES), served outside Cloudflare Access.
// Auth: Authorization: Bearer <phoneToken> + X-Rig-Id, checked against the rig's phone token hash before any routing.
import { type AppBridgeTokenResponse, AppTestTapRequest, HubError } from "@esp-auto/contracts";
import { bearer, newToken, sha256Hex, verifyRigToken } from "../auth.js";
import { setBridgeTokenHash } from "../db.js";
import type { Env, Handler } from "../env.js";
import { hubFor } from "../hub/client.js";
import { body, json } from "./router.js";

/** The rig the phone token opens; 401 for a missing header, unknown rig or wrong token (one message for all). */
async function phoneRig(req: Request, env: Env): Promise<string> {
  const rigId = req.headers.get("X-Rig-Id");
  const token = bearer(req);
  if (!rigId || !token || !(await verifyRigToken(env, rigId, "phone", token))) {
    throw new HubError("unauthorized", "phone token and X-Rig-Id required");
  }
  return rigId;
}

export const handleApp: Handler = async (req, env) => {
  const rigId = await phoneRig(req, env);
  const { pathname } = new URL(req.url);
  const route = `${req.method} ${pathname}`;
  const hub = hubFor(env, rigId);

  if (route === "POST /app/bridge-token") {
    // New hash first, so a board reconnecting with the old token in between is refused; then drop the open socket.
    const bridgeToken = newToken();
    if (!(await setBridgeTokenHash(env.DB, rigId, await sha256Hex(bridgeToken)))) throw new HubError("unauthorized", "rig is gone");
    await hub.dropBridge();
    return json({ bridgeToken } satisfies AppBridgeTokenResponse);
  }
  if (route === "GET /app/status") return json(await hub.status());
  if (route === "POST /app/test-tap") {
    const { x, y } = await body(req, AppTestTapRequest);
    // Setup must not interfere with a task: refuse while a run holds the rig (paused is refused by the hub).
    if ((await hub.status()).activeRunId) throw new HubError("busy", "a run is using this rig");
    return json(await hub.sendCommand({ cmd: { op: "tap", x, y } }));
  }
  throw new HubError("not_found", route);
};
