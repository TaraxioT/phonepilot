// Lane C. The website's phones-first routes (contracts/src/api.ts route table), behind Cloudflare Access (checked by
// handleApi before it calls in here):
//   GET/POST /api/phones · GET/PATCH/DELETE /api/phones/:phoneId · WS /api/phones/:phoneId/ws
//   POST /api/phones/:phoneId/{attach,use-clicker,detach,snapshot,stop,resume,command} · GET /api/clickers
// Website twins of the phone's setup routes (contracts/src/setup.ts WEB_SETUP_ROUTES, "either side"): the computer sets
// up the Clicker over USB for :phoneId. Same behaviour and errors as /app/*, only the phone is named in the path:
//   POST /api/phones/:phoneId/clickers       → AppNewClickerResponse (201; reuses a never-online setup Clicker, see newClickerFor)
//   POST /api/phones/:phoneId/bridge-token   → AppBridgeTokenResponse (409 needs_clicker without a Clicker)
//   POST /api/phones/:phoneId/setup-progress WebSetupProgressRequest (clicker_wifi / clicker_online) → 204; stored and
//        pushed like the phone's own reports, but never bumps the phone's last_seen
// Unattended (contracts/src/api.ts "Unattended" block; the hub does the work, DeviceHub.ts):
//   POST /api/phones/:phoneId/live-frame LiveFrameRequest → image/jpeg + LIVE_FRAME_HEADERS (nothing stored)
//   POST /api/phones/:phoneId/command    → the PERSON's command (DeviceHub.personCommand: allowed while paused, recorded
//        in a running task as user_action); set_secret / type_secret are refused
//   POST /api/phones/:phoneId/{wake,unlock,lock,learn-share} → PhoneSummary · PUT /api/phones/:phoneId/passcode → 204
//   PUT /api/phones/:phoneId/hands SetHandsRequest → PhoneSummary (iPhone: the hub switches AssistiveTouch itself, or not)
// Phone-scoped routes resolve phone → hub (its Clicker, or "phone:<id>") on every request.
import {
  type AppBridgeTokenResponse, AttachClickerRequest, type ClickerListResponse, CommandInput, CreatePhoneRequest, HubError,
  LearnShareRequest, LIVE_FRAME_HEADERS, LiveFrameRequest, type PhoneListResponse, RenamePhoneRequest, SetHandsRequest, SetPasscodeRequest,
  type SnapshotResponse, WakePhoneRequest, WebSetupProgressRequest,
} from "@phonepilot/contracts";
import { hubIdOf, listPhones } from "../db.js";
import type { Env } from "../env.js";
import { frameMeta } from "../hub/frames.js";
import {
  attachPhone, clickerSummaries, createPhone, deletePhone, detachPhone, hubOf, newClickerFor, phoneOr404, phoneSummaries, phoneSummary,
  NEEDS_CLICKER, recordSetup, renamePhone, rotateBridgeToken, servedPhone, setHandsAuto, useClickerFor,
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
  if ((p = match("/api/phones/:phoneId/passcode", pathname)) && m === "PUT") {
    const phone = await phoneOr404(env, p.phoneId!);
    const { passcode } = await body(req, SetPasscodeRequest);
    if (!phone.clickerId) throw new HubError("needs_clicker", NEEDS_CLICKER);
    await hubOf(env, phone).setPasscode(phone.id, passcode);
    return noContent();
  }
  if ((p = match("/api/phones/:phoneId/hands", pathname)) && m === "PUT") {
    const { auto } = await body(req, SetHandsRequest);
    await setHandsAuto(env, p.phoneId!, auto);
    return json(await phoneSummary(env, p.phoneId!));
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
      // Website twins of the phone's setup routes (WEB_SETUP_ROUTES): the computer sets the Clicker up over USB.
      case "clickers":
        return json(await newClickerFor(env, await phoneOr404(env, phoneId), new URL(req.url).origin), 201);
      case "bridge-token": {
        const res: AppBridgeTokenResponse = { bridgeToken: await rotateBridgeToken(env, await phoneOr404(env, phoneId)) };
        return json(res);
      }
      case "setup-progress": {
        const phone = await phoneOr404(env, phoneId);
        await recordSetup(env, phone, await body(req, WebSetupProgressRequest), Date.now(), "computer");
        return noContent();
      }
      case "command": {
        // The person's own command (remote control). It taps on whatever phone the Clicker serves, so only the served
        // phone may send one.
        const input = await body(req, CommandInput);
        const { clickerId } = await servedPhone(env, { phoneId });
        return json(await hubOf(env, { id: phoneId, clickerId }).personCommand(input));
      }
      case "live-frame": {
        const phone = await phoneOr404(env, phoneId);
        const opts = await optionalBody(req, LiveFrameRequest);
        const f = await hubOf(env, phone).liveFrame({ phoneId: phone.id, ...opts });
        return new Response(f.jpeg, { headers: { "content-type": "image/jpeg", "cache-control": "no-store",
          [LIVE_FRAME_HEADERS.w]: String(f.w), [LIVE_FRAME_HEADERS.h]: String(f.h), [LIVE_FRAME_HEADERS.ts]: String(f.ts) } });
      }
      case "wake": {
        const phone = await phoneOr404(env, phoneId);
        const { unlock } = await optionalBody(req, WakePhoneRequest);
        await hubOf(env, phone).wakePhone(phone.id, { unlock });
        return json(await phoneSummary(env, phoneId));
      }
      case "unlock": {
        const phone = await phoneOr404(env, phoneId);
        await hubOf(env, phone).unlockPhone(phone.id);
        return json(await phoneSummary(env, phoneId));
      }
      case "lock": {
        const phone = await phoneOr404(env, phoneId);
        await hubOf(env, phone).lockPhone(phone.id);
        return json(await phoneSummary(env, phoneId));
      }
      case "learn-share": {
        const phone = await phoneOr404(env, phoneId);
        const point = await optionalBody(req, LearnShareRequest);
        await hubOf(env, phone).learnShare(phone.id, point);
        return json(await phoneSummary(env, phoneId));
      }
      default:
        throw new HubError("not_found", "That isn't available.");
    }
  }
  return null;
}
