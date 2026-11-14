// Lane C. The website's phones-first routes (contracts/src/api.ts route table), behind Cloudflare Access (checked by
// handleApi before it calls in here):
//   GET/POST /api/phones · GET/PATCH/DELETE /api/phones/:phoneId · WS /api/phones/:phoneId/ws
//   POST /api/phones/:phoneId/{attach,use-clicker,detach,snapshot,stop,resume,command} · GET /api/clickers
// Phone-scoped routes resolve phone → hub (its Clicker, or "phone:<id>") on every request.
import {
  AttachClickerRequest, type ClickerListResponse, CommandInput, CreatePhoneRequest, HubError, type PhoneListResponse, RenamePhoneRequest,
  type SnapshotResponse,
} from "@esp-auto/contracts";
import { hubIdOf, listPhones } from "../db.js";
import type { Env } from "../env.js";
import { frameMeta } from "../hub/frames.js";
import {
  attachPhone, clickerSummaries, createPhone, deletePhone, detachPhone, hubOf, phoneOr404, phoneSummaries, phoneSummary, renamePhone,
  servedPhone, useClickerFor,
} from "../phones/service.js";
import { stopHub } from "./api.js";
import { body, json, match, noContent, optionalBody } from "./router.js";
import { forwardSocket } from "./ws.js";

/** Handles the request when it is one of these routes; null otherwise (handleApi carries on). */
export async function handlePhoneRoutes(req: Request, env: Env, pathname: string): Promise<Response | null> {
  const m = req.method;
  if (pathname === "/api/clickers" && m === "GET") {
    const res: ClickerListResponse = { clickers: await clickerSummaries(env) };
    return json(res);
  }
  if (pathname === "/api/phones") {
    if (m === "GET") {
      const res: PhoneListResponse = { phones: await phoneSummaries(env, await listPhones(env.DB)) };
      return json(res);
    }
    if (m === "POST") {
      const { name } = await optionalBody(req, CreatePhoneRequest);
      // The origin the browser used (behind Access: the public host), so the phone reaches the Worker that issued the token.
      return json(await createPhone(env, new URL(req.url).origin, name), 201);
    }
    return null;
  }
  let p;
  if ((p = match("/api/phones/:phoneId", pathname))) {
    const phoneId = p.phoneId!;
    if (m === "GET") return json(await phoneSummary(env, phoneId));
    if (m === "PATCH") {
      const { name } = await body(req, RenamePhoneRequest);
      await renamePhone(env, phoneId, name);
      return json(await phoneSummary(env, phoneId));
    }
    if (m === "DELETE") {
      await deletePhone(env, phoneId);
      return noContent();
    }
    return null;
  }
  if ((p = match("/api/phones/:phoneId/ws", pathname)) && m === "GET") {
    const phone = await phoneOr404(env, p.phoneId!);
    return forwardSocket(req, env, hubIdOf(phone), "ui", phone.id);
  }
  if ((p = match("/api/phones/:phoneId/:action", pathname)) && m === "POST") {
    const phoneId = p.phoneId!;
    switch (p.action) {
      case "attach": {
        const { clickerId } = await body(req, AttachClickerRequest);
        await attachPhone(env, phoneId, clickerId);
        return json(await phoneSummary(env, phoneId));
      }
      case "use-clicker":
        await useClickerFor(env, phoneId);
        return json(await phoneSummary(env, phoneId));
      case "detach":
        await detachPhone(env, phoneId);
        return json(await phoneSummary(env, phoneId));
      case "snapshot": {
        // This phone's own screen, also when its Clicker serves another phone (the sidebar's live mini screens).
        const phone = await phoneOr404(env, phoneId);
        const res: SnapshotResponse = { frame: frameMeta(await hubOf(env, phone).getFrame({ phoneId: phone.id })) };
        return json(res);
      }
      case "stop": {
        const phone = await phoneOr404(env, phoneId);
        return json(await stopHub(env, hubIdOf(phone)));
      }
      case "resume":
        return json(await hubOf(env, await phoneOr404(env, phoneId)).resume());
      case "command": {
        // A command taps on whatever phone the Clicker serves, so only the served phone may send one.
        const input = await body(req, CommandInput);
        const { clickerId } = await servedPhone(env, { phoneId });
        return json(await hubOf(env, { id: phoneId, clickerId }).sendCommand(input));
      }
      default:
        throw new HubError("not_found", "That isn't available.");
    }
  }
  return null;
}
