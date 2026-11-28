// Lane C. Public /api/* (Cloudflare Access) except /api/recipes*. The phones-first routes (/api/phones*, /api/clickers)
// live in ./phones.ts; /api/rigs* are the legacy routes (decisions D-5), implemented on the phones / rigs tables.
import {
  AddPhoneRequest, type AddPhoneResponse, ApprovalDecision, ApprovalState, CommandInput, CreateRigRequest, type CreateRigResponse,
  HubError, hubErrorCode, type Run, type RunDetail, SetActivePhoneRequest,
  type ApprovalListResponse, type RigListResponse, type RigStatus, RUNNER_DO_NAME, type RunListResponse, type RunnerStatus, type SnapshotResponse,
  StartRunRequest, type StartRunResponse,
} from "@phonepilot/contracts";
import { startAgentRun } from "../agent/startRun.js";
import { newToken, requireAccess, sha256Hex } from "../auth.js";
import {
  deleteRigRows, getApproval, getRig, getRun, insertPhone, insertRig, insertRun, listApprovals, listClickerPhones, listRigs, listRunEvents, listRuns,
  newId, newPhoneId, newRunId, rigUsage, setRunStatus,
} from "../db.js";
import { defaultPhoneName, Refused, servedPhone } from "../phones/service.js";
import { handlePhoneRoutes } from "./phones.js";
import { frameMeta } from "../hub/frames.js";
import { cancelRunExecution } from "./cancel.js";
import { hubFor } from "../hub/client.js";
import type { Env, Handler } from "../env.js";
import { body, conflict, json, match, noContent, optionalBody, hubErrorResponse } from "./router.js";
import { forwardSocket } from "./ws.js";

/** What starts and stops run execution (lanes A and R). Tests replace these; the Worker's module graph can't be vi.mock'ed. */
export const runDeps = { startAgentRun, cancelRunExecution };

export const offlineStatus = (rigId: string): RigStatus => ({ rigId, paused: false, activeRunId: null,
  bridge: { online: false, bleConnected: false, lastSeen: null }, phone: { online: false, lastSeen: null } });

/** Legacy (POST /api/rigs*): phonebridge://pair?u=…&r=<rigId>&t=… (apps still accept r=; the server resolves by token). */
export function legacyPairingUri(origin: string, rigId: string, phoneToken: string): string {
  return `phonebridge://pair?u=${encodeURIComponent(origin)}&r=${encodeURIComponent(rigId)}&t=${encodeURIComponent(phoneToken)}`;
}

/** Legacy: https://<origin>/pair#r=<rigId>&t=<phoneToken>; the token stays in the fragment. */
export function legacyPairingLink(origin: string, rigId: string, phoneToken: string): string {
  return `${origin}/pair#r=${encodeURIComponent(rigId)}&t=${encodeURIComponent(phoneToken)}`;
}

/** "Phone N" with N = number of rigs + 1, bumped past any name already taken. */
async function defaultRigName(env: Env): Promise<string> {
  const rigs = await listRigs(env.DB);
  const taken = new Set(rigs.map((r) => r.name));
  let n = rigs.length + 1;
  while (taken.has(`Phone ${n}`)) n++;
  return `Phone ${n}`;
}

/** One-click "Add phone": both fields optional; the platform is corrected from the phone's hello (DeviceHub). */
async function createRig(req: Request, env: Env): Promise<Response> {
  const input = await optionalBody(req, CreateRigRequest);
  const name = input.name ?? (await defaultRigName(env));
  const platform = input.platform ?? "android";
  const rigId = newId();
  const bridgeToken = newToken();
  const phoneToken = newToken();
  await insertRig(env.DB, { id: rigId, name, platform, createdAt: Date.now(),
    bridgeTokenHash: await sha256Hex(bridgeToken), phoneTokenHash: await sha256Hex(phoneToken) });
  // The origin the browser used (behind Access: the public host), so the phone reaches the same Worker that issued the token.
  const origin = new URL(req.url).origin;
  const res: CreateRigResponse = { rigId, bridgeToken, phoneToken, phonePairingUri: legacyPairingUri(origin, rigId, phoneToken),
    pairingLink: legacyPairingLink(origin, rigId, phoneToken) };
  return json(res, 201);
}

/**
 * Legacy: attaches one more phone to the rig's Clicker (attach "pending" until its Bluetooth link is up): a new phone
 * token (shown once) and its pairing links, built like createRig's.
 */
async function addPhone(req: Request, env: Env, rigId: string): Promise<Response> {
  const input = await optionalBody(req, AddPhoneRequest);
  const existing = await listClickerPhones(env.DB, rigId);
  const name = input.name ?? defaultPhoneName(existing.map((p) => p.name));
  const phoneId = newPhoneId();
  const phoneToken = newToken();
  // Platform is a placeholder until the phone's hello corrects it (DeviceHub), like createRig's default.
  await insertPhone(env.DB, { id: phoneId, name, platform: "android", tokenHash: await sha256Hex(phoneToken), createdAt: Date.now(),
    clickerId: rigId, attachState: "pending" });
  await hubFor(env, rigId).phonesChanged().catch((e: unknown) => console.error(`clicker ${rigId}: phone list not refreshed`, e));
  const origin = new URL(req.url).origin;
  const res: AddPhoneResponse = { rigId, phoneId, phoneToken, phonePairingUri: legacyPairingUri(origin, rigId, phoneToken),
    pairingLink: legacyPairingLink(origin, rigId, phoneToken) };
  return json(res, 201);
}

/** Legacy "switch the board": Use it here for one of the Clicker's phones; 409 busy during a run, 409 conflict for same-kind on old firmware. */
async function setActivePhone(req: Request, env: Env, rigId: string): Promise<Response> {
  const { phoneId } = await body(req, SetActivePhoneRequest);
  let res;
  try {
    res = await hubFor(env, rigId).useClicker(phoneId);
  } catch (e) {
    if (hubErrorCode(e) === "busy") return Response.json({ error: "busy", detail: "A task is using this Phonepilot Keyboard. Stop it or wait for it to finish." }, { status: 409 });
    throw e;
  }
  return res.ok ? json(res.status) : conflict(res.conflict);
}

/**
 * Removes a stray rig: only one whose board never connected and that has no runs (or recipe schedules); else 409.
 * The hub is wiped first (it refuses once a board has connected), then the rig's D1 rows.
 */
async function deleteRig(env: Env, rigId: string): Promise<Response> {
  const usage = await rigUsage(env.DB, rigId);
  if (usage.runs > 0) return conflict("This phone has tasks in its history, so it can't be removed.");
  if (usage.schedules > 0) return conflict("A routine is scheduled on this phone. Remove the schedule first.");
  if (!(await hubFor(env, rigId).forget())) {
    return conflict("A Phonepilot Keyboard has connected to this phone, so it can't be removed here. Detach the Keyboard first.");
  }
  await deleteRigRows(env.DB, rigId);
  return noContent();
}

/** Removes one phone from the rig's board: not the active phone, not the last one (409). */
async function deletePhone(env: Env, rigId: string, phoneId: string): Promise<Response> {
  const res = await hubFor(env, rigId).removePhone(phoneId);
  return res.ok ? noContent() : conflict(res.conflict);
}

async function getRigs(env: Env): Promise<Response> {
  const rigs = await listRigs(env.DB);
  const statuses = await Promise.all(rigs.map((r) => hubFor(env, r.id).status().catch(() => offlineStatus(r.id))));
  const res: RigListResponse = { rigs: rigs.map((r, i) => ({ ...r, status: statuses[i]! })) };
  return json(res);
}

async function rigOr404(env: Env, rigId: string) {
  const rig = await getRig(env.DB, rigId);
  if (!rig) throw new HubError("not_found", "That Phonepilot Keyboard isn't in your account any more.");
  return rig;
}

/**
 * Starts a task BY PHONE (legacy rigId: that Clicker's served phone). needs_clicker (409) when the phone has no Clicker
 * that serves it now; 409 when another run holds the Clicker. The run row keeps the phone's id and name.
 */
export async function startRunFor(env: Env, target: { phoneId?: string | undefined; rigId?: string | undefined }, prompt: string): Promise<Response> {
  const { phone, clickerId: rigId } = await servedPhone(env, target);
  const hub = hubFor(env, rigId);
  const runId = newRunId();
  if (!(await hub.claimRun(runId))) return conflict("A task is already using this Phonepilot Keyboard. Stop it or wait for it to finish.");
  const run: Run = { id: runId, rigId, kind: "agent", status: "queued", prompt, recipeId: null, recipeVersion: null, summary: null,
    startedAt: Date.now(), endedAt: null, phoneId: phone.id, phoneName: phone.name };
  try {
    await insertRun(env.DB, run);
    await hub.appendRunEvent(runId, { type: "status", status: "queued" });
    await runDeps.startAgentRun(env, { runId, rigId, phoneId: phone.id, phoneName: phone.name, kind: "agent", prompt, platform: phone.platform });
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    await setRunStatus(env.DB, runId, "failed", `could not start: ${detail}`);
    await hub.appendRunEvent(runId, { type: "done", outcome: "failed", summary: `could not start: ${detail}` }).catch(() => undefined);
    await hub.releaseRun(runId);
    throw e;
  }
  const res: StartRunResponse = { runId };
  return json(res, 201);
}

async function startRun(req: Request, env: Env): Promise<Response> {
  const { phoneId, rigId, prompt } = await body(req, StartRunRequest);
  return startRunFor(env, { phoneId, rigId }, prompt);
}

/** Kill switch: release all HID input, pause the hub, cancel the active run and stop whatever executes it → RigStatus. */
export async function stopHub(env: Env, rigId: string): Promise<RigStatus> {
  const hub = hubFor(env, rigId);
  const status = await hub.stop();
  if (status.activeRunId) {
    const runId = status.activeRunId;
    // Whatever fails below, the rig is freed: a dead run must never keep it.
    try {
      const run = await getRun(env.DB, runId);
      if (run && (await setRunStatus(env.DB, run.id, "cancelled", "Stopped by user"))) {
        await hub.appendRunEvent(run.id, { type: "done", outcome: "cancelled", summary: "Stopped by user" })
          .catch((e: unknown) => console.error("stop: done event for", run.id, "not stored", e));
      }
      if (run) await runDeps.cancelRunExecution(env, run).catch((e: unknown) => console.error("stop: cancel", run.id, "failed", e));
    } finally {
      await hub.releaseRun(runId);
    }
  }
  return hub.status();
}

async function getFrame(env: Env, key: string): Promise<Response> {
  if (!key.startsWith("frames/")) throw new HubError("not_found", "That screenshot isn't there any more.");
  const obj = await env.FRAMES.get(key);
  if (!obj) throw new HubError("not_found", "That screenshot isn't there any more.");
  return new Response(obj.body, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=31536000, immutable",
    ETag: obj.httpEtag } });
}

export const handleApi: Handler = async (req, env) => {
  await requireAccess(req, env);
  try {
    return await route(req, env);
  } catch (e) {
    if (e instanceof Refused) return e.response();
    const res = hubErrorResponse(e);
    if (res) return res;
    throw e;
  }
};

async function route(req: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(req.url);
  const m = req.method;
  const phones = await handlePhoneRoutes(req, env, pathname);
  if (phones) return phones;
  if (pathname === "/api/rigs" && m === "GET") return getRigs(env);
  if (pathname === "/api/rigs" && m === "POST") return createRig(req, env);
  let p;
  if ((p = match("/api/rigs/:rigId", pathname)) && m === "DELETE") {
    await rigOr404(env, p.rigId!);
    return deleteRig(env, p.rigId!);
  }
  if ((p = match("/api/rigs/:rigId/phones/:phoneId", pathname)) && m === "DELETE") {
    await rigOr404(env, p.rigId!);
    return deletePhone(env, p.rigId!, p.phoneId!);
  }
  if ((p = match("/api/rigs/:rigId/:action", pathname)) && m === "POST" && p.action !== "ws") {
    const rigId = p.rigId!;
    await rigOr404(env, rigId);
    const hub = hubFor(env, rigId);
    switch (p.action) {
      case "stop": return json(await stopHub(env, rigId));
      case "resume": return json(await hub.resume());
      case "phones": return addPhone(req, env, rigId);
      case "active-phone": return setActivePhone(req, env, rigId);
      // The person's own command (legacy twin of /api/phones/:phoneId/command).
      case "command": return json(await hub.personCommand(await body(req, CommandInput)));
      case "snapshot": {
        const res: SnapshotResponse = { frame: frameMeta(await hub.getFrame({})) };
        return json(res);
      }
    }
  }
  if (pathname === "/api/runner" && m === "GET") {
    const res: RunnerStatus = await env.AGENT_RUNNER.getByName(RUNNER_DO_NAME).status();
    return json(res);
  }
  if (pathname === "/api/runs" && m === "POST") return startRun(req, env);
  if (pathname === "/api/runs" && m === "GET") {
    const q = new URL(req.url).searchParams;
    const res: RunListResponse = { runs: await listRuns(env.DB, { phoneId: q.get("phoneId") ?? undefined, rigId: q.get("rigId") ?? undefined }) };
    return json(res);
  }
  if ((p = match("/api/runs/:runId", pathname)) && m === "GET") {
    const run = await getRun(env.DB, p.runId!);
    if (!run) throw new HubError("not_found", "That task isn't there any more.");
    const res: RunDetail = { run, events: await listRunEvents(env.DB, run.id) };
    return json(res);
  }
  if (pathname.startsWith("/api/frames/") && m === "GET") {
    let key: string;
    try { key = decodeURIComponent(pathname.slice("/api/frames/".length)); } catch { throw new HubError("bad_request", "frame key"); }
    return getFrame(env, key);
  }
  if ((p = match("/api/rigs/:rigId/ws", pathname)) && m === "GET") {
    if (!(await getRig(env.DB, p.rigId!))) throw new HubError("not_found", "That Phonepilot Keyboard isn't in your account any more.");
    return forwardSocket(req, env, p.rigId!, "ui");
  }
  if (pathname === "/api/approvals" && m === "GET") {
    const raw = new URL(req.url).searchParams.get("status");
    const status = raw === null ? undefined : ApprovalState.safeParse(raw);
    if (status && !status.success) throw new HubError("bad_request", "Choose a valid status.");
    const res: ApprovalListResponse = { approvals: await listApprovals(env.DB, status?.data) };
    return json(res);
  }
  if ((p = match("/api/approvals/:id", pathname)) && m === "POST") {
    const { decision } = await body(req, ApprovalDecision);
    const approval = await getApproval(env.DB, p.id!);
    if (!approval) throw new HubError("not_found", "That approval isn't there any more.");
    const res = await hubFor(env, approval.rigId).decideApproval(approval.id, decision);
    if (!res.ok) return conflict(`You already ${res.status === "approved" ? "approved" : "declined"} this.`);
    return json(await getApproval(env.DB, approval.id));
  }
  throw new HubError("not_found", "That isn't available.");
}
