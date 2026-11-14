// Lane C. Public /api/* (Cloudflare Access) except /api/recipes*.
import {
  AddPhoneRequest, type AddPhoneResponse, ApprovalDecision, ApprovalState, CommandInput, CreateRigRequest, type CreateRigResponse,
  HubError, hubErrorCode, type Run, type RunDetail, SetActivePhoneRequest,
  type ApprovalListResponse, type RigListResponse, type RigStatus, RUNNER_DO_NAME, type RunListResponse, type RunnerStatus, type SnapshotResponse,
  StartRunRequest, type StartRunResponse,
} from "@esp-auto/contracts";
import { startAgentRun } from "../agent/startRun.js";
import { newToken, requireAccess, sha256Hex } from "../auth.js";
import {
  deleteRigRows, getApproval, getRig, getRun, insertRig, insertRigPhone, insertRun, listApprovals, listRigPhones, listRigs, listRunEvents, listRuns, newId,
  newRunId, rigUsage, setRunStatus,
} from "../db.js";
import { frameMeta } from "../hub/frames.js";
import { cancelRunExecution } from "./cancel.js";
import { hubFor } from "../hub/client.js";
import type { Env, Handler } from "../env.js";
import { body, conflict, json, match, noContent, optionalBody } from "./router.js";
import { forwardSocket } from "./ws.js";

/** What starts and stops run execution (lanes A and R). Tests replace these; the Worker's module graph can't be vi.mock'ed. */
export const runDeps = { startAgentRun, cancelRunExecution };

export const offlineStatus = (rigId: string): RigStatus => ({ rigId, paused: false, activeRunId: null,
  bridge: { online: false, bleConnected: false, lastSeen: null }, phone: { online: false, lastSeen: null } });

export function phonePairingUri(origin: string, rigId: string, phoneToken: string): string {
  return `phonebridge://pair?u=${encodeURIComponent(origin)}&r=${encodeURIComponent(rigId)}&t=${encodeURIComponent(phoneToken)}`;
}

/** https://<origin>/pair#r=<rigId>&t=<phoneToken>: an App Link / Universal Link; the token stays in the fragment. */
export function pairingLink(origin: string, rigId: string, phoneToken: string): string {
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
  const res: CreateRigResponse = { rigId, bridgeToken, phoneToken, phonePairingUri: phonePairingUri(origin, rigId, phoneToken),
    pairingLink: pairingLink(origin, rigId, phoneToken) };
  return json(res, 201);
}

/** "Phone N" with N = the rig's phone count + 1, bumped past any name already taken on this rig. */
function defaultPhoneName(taken: string[]): string {
  const names = new Set(taken);
  let n = taken.length + 1;
  while (names.has(`Phone ${n}`)) n++;
  return `Phone ${n}`;
}

/** Pairs one more phone to the rig's board: a new phone token (shown once) and its pairing links, built like createRig's. */
async function addPhone(req: Request, env: Env, rigId: string): Promise<Response> {
  const input = await optionalBody(req, AddPhoneRequest);
  const existing = await listRigPhones(env.DB, rigId);
  const name = input.name ?? defaultPhoneName(existing.map((p) => p.name));
  const phoneId = `ph_${newId()}`;
  const phoneToken = newToken();
  // Platform is a placeholder until the phone's hello corrects it (DeviceHub), like createRig's default.
  await insertRigPhone(env.DB, { id: phoneId, rigId, name, platform: "android", createdAt: Date.now(), tokenHash: await sha256Hex(phoneToken) });
  await hubFor(env, rigId).phonesChanged().catch((e: unknown) => console.error(`rig ${rigId}: phone list not refreshed`, e));
  const origin = new URL(req.url).origin;
  const res: AddPhoneResponse = { rigId, phoneId, phoneToken, phonePairingUri: phonePairingUri(origin, rigId, phoneToken),
    pairingLink: pairingLink(origin, rigId, phoneToken) };
  return json(res, 201);
}

/** Switches the board to another of the rig's phones; 409 busy while a run holds the rig (contracts/src/api.ts). */
async function setActivePhone(req: Request, env: Env, rigId: string): Promise<Response> {
  const { phoneId } = await body(req, SetActivePhoneRequest);
  try {
    return json(await hubFor(env, rigId).setActivePhone(phoneId));
  } catch (e) {
    if (hubErrorCode(e) === "busy") return Response.json({ error: "busy", detail: "a run is using this rig" }, { status: 409 });
    throw e;
  }
}

/**
 * Removes a stray rig: only one whose board never connected and that has no runs (or recipe schedules); else 409.
 * The hub is wiped first (it refuses once a board has connected), then the rig's D1 rows.
 */
async function deleteRig(env: Env, rigId: string): Promise<Response> {
  const usage = await rigUsage(env.DB, rigId);
  if (usage.runs > 0) return conflict("This phone has runs in its history, so it can't be removed.");
  if (usage.schedules > 0) return conflict("A recipe is scheduled on this phone. Remove the schedule first.");
  if (!(await hubFor(env, rigId).forget())) {
    return conflict("A board has connected to this phone, so it can't be removed here. Remove phones from the board instead.");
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
  if (!rig) throw new HubError("not_found", `rig ${rigId}`);
  return rig;
}

async function startRun(req: Request, env: Env): Promise<Response> {
  const { rigId, prompt } = await body(req, StartRunRequest);
  const rig = await rigOr404(env, rigId);
  const hub = hubFor(env, rigId);
  const runId = newRunId();
  if (!(await hub.claimRun(runId))) return conflict("another run is active on this rig");
  const run: Run = { id: runId, rigId, kind: "agent", status: "queued", prompt, recipeId: null, recipeVersion: null, summary: null,
    startedAt: Date.now(), endedAt: null };
  try {
    await insertRun(env.DB, run);
    await hub.appendRunEvent(runId, { type: "status", status: "queued" });
    await runDeps.startAgentRun(env, { runId, rigId, kind: "agent", prompt, platform: rig.platform });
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

/** Kill switch: release all HID input, pause the rig, cancel the active run and stop whatever executes it. */
async function stopRig(env: Env, rigId: string): Promise<Response> {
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
  return json(await hub.status());
}

async function getFrame(env: Env, key: string): Promise<Response> {
  if (!key.startsWith("frames/")) throw new HubError("not_found", "frame");
  const obj = await env.FRAMES.get(key);
  if (!obj) throw new HubError("not_found", "frame");
  return new Response(obj.body, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=31536000, immutable",
    ETag: obj.httpEtag } });
}

export const handleApi: Handler = async (req, env) => {
  await requireAccess(req, env);
  const { pathname } = new URL(req.url);
  const m = req.method;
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
      case "stop": return stopRig(env, rigId);
      case "resume": return json(await hub.resume());
      case "phones": return addPhone(req, env, rigId);
      case "active-phone": return setActivePhone(req, env, rigId);
      case "command": return json(await hub.sendCommand(await body(req, CommandInput)));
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
    const res: RunListResponse = { runs: await listRuns(env.DB, new URL(req.url).searchParams.get("rigId") ?? undefined) };
    return json(res);
  }
  if ((p = match("/api/runs/:runId", pathname)) && m === "GET") {
    const run = await getRun(env.DB, p.runId!);
    if (!run) throw new HubError("not_found", `run ${p.runId}`);
    const res: RunDetail = { run, events: await listRunEvents(env.DB, run.id) };
    return json(res);
  }
  if (pathname.startsWith("/api/frames/") && m === "GET") {
    let key: string;
    try { key = decodeURIComponent(pathname.slice("/api/frames/".length)); } catch { throw new HubError("bad_request", "frame key"); }
    return getFrame(env, key);
  }
  if ((p = match("/api/rigs/:rigId/ws", pathname)) && m === "GET") {
    if (!(await getRig(env.DB, p.rigId!))) throw new HubError("not_found", "rig");
    return forwardSocket(req, env, p.rigId!, "ui");
  }
  if (pathname === "/api/approvals" && m === "GET") {
    const raw = new URL(req.url).searchParams.get("status");
    const status = raw === null ? undefined : ApprovalState.safeParse(raw);
    if (status && !status.success) throw new HubError("bad_request", "unknown status");
    const res: ApprovalListResponse = { approvals: await listApprovals(env.DB, status?.data) };
    return json(res);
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
