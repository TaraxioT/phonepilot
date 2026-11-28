// Lane C. Phone app API under /app/* (contracts/src/setup.ts APP_ROUTES), served outside Cloudflare Access.
// Auth: Authorization: Bearer <phoneToken> only, looked up by its hash (phones_token index) before any routing.
// X-Rig-Id from older apps is ignored. The phone → hub resolution (its Clicker, or "phone:<id>") happens per request,
// so attaching, moving or detaching a phone is a server-side change and the app never re-pairs.
import {
  type AppActivity, type AppBridgeTokenResponse, AppTestTapRequest, AttachClickerRequest, HubError, type RigStatus, SetupProgressRequest,
  SharePromptRequest,
} from "@phonepilot/contracts";
import { requirePhone } from "../auth.js";
import type { Env, Handler } from "../env.js";
import { hubFor } from "../hub/client.js";
import {
  attachPhone, busy, detachPhone, hubOf, newClickerFor, recordSetup, Refused, rotateBridgeToken, servedPhone, touchPhone, useClickerFor,
} from "../phones/service.js";
import { body, json, noContent, hubErrorResponse } from "./router.js";
import { listRuns, runActivityEvents } from "../db.js";

/** A finished task stays visible on the phone's home screen this long. */
export const ACTIVITY_LINGER_MS = 10 * 60 * 1000;

/** GET /app/activity: the phone's newest task while it runs (or recently ended), with its step count and latest words. */
export async function phoneActivity(env: Env, phoneId: string, now = Date.now()): Promise<AppActivity> {
  const [run] = await listRuns(env.DB, { phoneId }, 1);
  if (!run || (run.endedAt !== null && now - run.endedAt > ACTIVITY_LINGER_MS)) return { run: null };
  // Polled every ~2 s per phone: D1 returns only the step count and the latest rows, not every event of the run.
  const { steps: step, lastAction, words } = await runActivityEvents(env.DB, run.id);
  const action = lastAction ? describeAction(lastAction.action) : null;
  const last = (words ?? action)?.replace(/\s+/g, " ").slice(0, 200) ?? null;
  return { run: { id: run.id, prompt: run.prompt, status: run.status, step, last, startedAt: run.startedAt, endedAt: run.endedAt } };
}

/** Plain words for an action, for the phone's "What the AI is doing" line. */
function describeAction(a: { op: string } & Record<string, unknown>): string {
  switch (a.op) {
    case "tap_text": return `Tapped "${String(a["text"] ?? "")}"`;
    case "tap": return "Tapped the screen";
    case "long_press": return "Pressed and held";
    case "swipe": return "Swiped";
    case "type": return "Typed text";
    case "key": return "Pressed a key";
    case "open_app": return `Opened ${String(a["name"] ?? "an app")}`;
    case "system": return `Pressed ${String(a["action"] ?? "a button").replace(/_/g, " ")}`;
    case "wait": return "Waited";
    case "expect": return `Checked for "${String(a["text"] ?? "")}"`;
    case "screenshot": return "Saved a screenshot";
    case "run_shortcut": return `Ran the shortcut ${String(a["name"] ?? "")}`;
    default: return "Working";
  }
}

/** `you` (only on /app/* responses): the calling phone, so the app can tell whether its Clicker serves it. */
const withYou = (status: RigStatus, phoneId: string): RigStatus => ({ ...status, you: phoneId });

async function route(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const phone = await requirePhone(req, env);
  const { pathname } = new URL(req.url);
  const r = `${req.method} ${pathname}`;
  // The first authenticated request records `linked` (pushed live to the computer's Add phone sheet).
  if (r === "POST /app/setup-progress") {
    const input = await body(req, SetupProgressRequest);
    await touchPhone(env, phone);
    await recordSetup(env, phone, input);
    // iPhone hands: the attach sheet waiting for AssistiveTouch gets it turned on by the hub (DeviceHub.handsForSetup).
    if (phone.platform === "ios" && input.step === "test_tap") {
      ctx.waitUntil(hubOf(env, phone).handsForSetup(phone.id, input)
        .catch((e: unknown) => console.warn(`phone ${phone.id}: hands on for setup failed`, e)));
    }
    return noContent();
  }
  ctx.waitUntil(touchPhone(env, phone));

  if (r === "GET /app/status") return json(withYou(await hubOf(env, phone).status(), phone.id));
  if (r === "GET /app/activity") return json(await phoneActivity(env, phone.id));
  if (r === "POST /app/attach") {
    const { clickerId } = await body(req, AttachClickerRequest);
    return json(withYou(await attachPhone(env, phone.id, clickerId), phone.id));
  }
  if (r === "POST /app/clickers") return json(await newClickerFor(env, phone, new URL(req.url).origin), 201);
  if (r === "POST /app/bridge-token") {
    const res: AppBridgeTokenResponse = { bridgeToken: await rotateBridgeToken(env, phone) };
    return json(res);
  }
  if (r === "POST /app/use-clicker" || r === "POST /app/use-board") return json(withYou(await useClickerFor(env, phone.id), phone.id));
  if (r === "POST /app/detach") return json(withYou(await detachPhone(env, phone.id), phone.id));
  if (r === "POST /app/test-tap") {
    const { x, y } = await body(req, AppTestTapRequest);
    const { clickerId } = await servedPhone(env, { phoneId: phone.id });
    const hub = hubFor(env, clickerId);
    // Setup must not interfere with a task: 409 busy while a run holds the Clicker. It is the person's own tap (they hold
    // the phone), so it counts as theirs: allowed while the AI is stopped (paused), with the person's rate budget.
    if ((await hub.status()).activeRunId) throw busy();
    // The app taps only once it sees AssistiveTouch on; a hands on the hub started for its sheet ends first. The test
    // tap never starts hands on itself (that would leave the app and its target).
    await hub.handsSettled(phone.id);
    return json(await hub.personCommand({ cmd: { op: "tap", x, y } }, { testTap: true }));
  }
  if (r === "POST /app/share-prompt") {
    const { state } = await body(req, SharePromptRequest);
    await hubOf(env, phone).sharePrompt(phone.id, state);
    return noContent();
  }
  throw new HubError("not_found", "That isn't available.");
}

export const handleApp: Handler = async (req, env, ctx) => {
  try {
    return await route(req, env, ctx);
  } catch (e) {
    if (e instanceof Refused) return e.response();
    const res = hubErrorResponse(e);
    if (res) return res;
    throw e;
  }
};
