// Lane C. Phones first (docs/decisions/2026-11-14-phones-first.md): phones, their Clicker, and the hub each one belongs
// to. Shared by the website routes (/api/phones*, /api/clickers), the phone app (/app/*), the internal mirrors
// (/internal/phones*), runs and routines. D1 is the source of truth; every change here also tells the hubs involved, so
// their cached rosters, their live status (UI sockets) and the Clicker's screen follow at once.
import {
  type AppNewClickerResponse, type ClickerSummary, clickerFeatures, type CreatePhoneResponse, HubError, hubErrorCode, type PhoneSummary,
  type RigStatus, type Run, type SetupProgressRequest, type SetupStep,
} from "@phonepilot/contracts";
import { newToken, sha256Hex } from "../auth.js";
import {
  deletePhoneRow, getActivePhoneId, getClicker, getPhone, hubIdOf, insertClicker, insertPhone, isUnusedSetupClicker, lastRunsByPhone,
  listClickers, listPhones, markAttached, newId, newPhoneId, type PhoneRow, PHONE_HUB_PREFIX, renamePhoneRow, setActivePhoneRow,
  setBridgeTokenHash, setPhoneClicker, setPhoneHandsAuto, setPhoneLastSeen, setPhoneSetup,
} from "../db.js";
import type { Env } from "../env.js";
import { hubFor } from "../hub/client.js";
import { CLOSE_MOVED, CLOSE_REMOVED } from "../hub/DeviceHub.js";
import { clickerDisplayName } from "../hub/ui.js";

/** needs_clicker detail for a phone with no Clicker (contract text). */
export const NEEDS_CLICKER = "Attach a Phonepilot Keyboard so the AI can work on this phone.";
/** The firmware that adds same-kind switching and in-app iPhone attach. */
export const UPDATE_TO = "0.3.0";
/** last_seen is written at most this often per phone from /app/* and /ws/phone (the hubs track live presence). */
export const LAST_SEEN_WRITE_MS = 60_000;

/** A 409 the routes return as ApiError { error, detail } (busy, or a conflict such as "Update the Clicker…"). */
export class Refused extends Error {
  constructor(readonly error: "busy" | "conflict", readonly detail: string) {
    super(detail);
    this.name = "Refused";
  }
  response(): Response {
    return Response.json({ error: this.error, detail: this.detail }, { status: 409 });
  }
}

const BUSY_TEXT = "A task is using this Phonepilot Keyboard. Stop it or wait for it to finish.";
export const busy = (): Refused => new Refused("busy", BUSY_TEXT);

/** Hub busy (a run holds the Clicker) arrives over RPC as "busy: …": turn it into the 409 the routes return. */
export function busyAs409(e: unknown): unknown {
  return hubErrorCode(e) === "busy" ? busy() : e;
}

/** DeviceHub.useClicker over RPC: the new status, or the 409 it refused with. */
async function useOn(env: Env, clickerId: string, phoneId: string, attach: boolean): Promise<RigStatus> {
  let res;
  try {
    res = await hubFor(env, clickerId).useClicker(phoneId, { attach });
  } catch (e) {
    throw busyAs409(e);
  }
  if (!res.ok) throw new Refused("conflict", res.conflict);
  return res.status;
}

export async function phoneOr404(env: Env, phoneId: string): Promise<PhoneRow> {
  const phone = await getPhone(env.DB, phoneId);
  if (!phone) throw new HubError("not_found", "That phone isn't in your account any more.");
  return phone;
}

export const hubOf = (env: Env, phone: { id: string; clickerId: string | null }) => hubFor(env, hubIdOf(phone));

// ── pairing ─────────────────────────────────────────────────────────────────
/** phonebridge://pair?u=<origin>&p=<phoneId>&t=<token> (decisions D-3). */
export function phonePairingUri(origin: string, phoneId: string, token: string): string {
  return `phonebridge://pair?u=${encodeURIComponent(origin)}&p=${encodeURIComponent(phoneId)}&t=${encodeURIComponent(token)}`;
}
/** https://<origin>/pair#p=<phoneId>&t=<token>: the QR. The token sits in the fragment, so it never reaches a server. */
export function pairingLink(origin: string, phoneId: string, token: string): string {
  return `${origin}/pair#p=${encodeURIComponent(phoneId)}&t=${encodeURIComponent(token)}`;
}

/** "Phone N" with N = number of phones + 1, bumped past any name already taken. */
export function defaultPhoneName(taken: string[]): string {
  const names = new Set(taken);
  let n = taken.length + 1;
  while (names.has(`Phone ${n}`)) n++;
  return `Phone ${n}`;
}

/**
 * Add phone: a phone with no Clicker (its own hub), platform android until its first hello says otherwise. The token is
 * returned once; only its hash is stored.
 */
export async function createPhone(env: Env, origin: string, name?: string): Promise<CreatePhoneResponse> {
  const phoneName = name ?? defaultPhoneName((await listPhones(env.DB)).map((p) => p.name));
  const phoneId = newPhoneId();
  const phoneToken = newToken();
  await insertPhone(env.DB, { id: phoneId, name: phoneName, platform: "android", tokenHash: await sha256Hex(phoneToken), createdAt: Date.now() });
  return { phoneId, phoneToken, phonePairingUri: phonePairingUri(origin, phoneId, phoneToken), pairingLink: pairingLink(origin, phoneId, phoneToken) };
}

// ── setup progress and presence ─────────────────────────────────────────────
/** The Clicker network steps either side can do (the computer over USB, the phone over Bluetooth). */
const EITHER_SIDE_STEPS: ReadonlySet<SetupStep> = new Set<SetupStep>(["clicker_wifi", "clicker_online"]);

/**
 * Stores one onboarding step on the phone (latest report per step) and pushes it live through its hub's status.
 * clicker_connected done also finishes a pending attach. `from` "computer" (POST /api/phones/:id/setup-progress) leaves
 * the phone's last_seen alone: the phone did not check in. For clicker_wifi / clicker_online a `skipped` report never
 * replaces a stored `done` (the other side already did the step; "Not needed" must not undo it).
 */
export async function recordSetup(env: Env, phone: PhoneRow, req: SetupProgressRequest, now = Date.now(),
  from: "phone" | "computer" = "phone"): Promise<void> {
  // Kept as it is (still a 204). The phone's presence was already recorded by touchPhone on its request.
  if (req.state === "skipped" && EITHER_SIDE_STEPS.has(req.step) && phone.setup[req.step]?.state === "done") return;
  const setup = { ...phone.setup, [req.step]: { state: req.state, ...(req.detail !== undefined ? { detail: req.detail } : {}), at: now } };
  await setPhoneSetup(env.DB, phone.id, setup, from === "phone" ? now : null);
  phone.setup = setup;
  if (from === "phone") phone.lastSeen = now;
  if (req.step === "clicker_connected" && req.state === "done" && phone.attachState === "pending") {
    if (await markAttached(env.DB, phone.id)) phone.attachState = "attached";
  }
  await hubOf(env, phone).phonesChanged();
}

/**
 * Called on every authenticated phone request (/app/*, /ws/phone): records `linked` the first time (pushed live, so
 * the computer's Add phone sheet ticks), and last_seen at most every LAST_SEEN_WRITE_MS. Never fails the request.
 */
export async function touchPhone(env: Env, phone: PhoneRow, now = Date.now()): Promise<void> {
  try {
    if (!phone.setup.linked) await recordSetup(env, phone, { step: "linked", state: "done" }, now);
    else if (phone.lastSeen === null || now - phone.lastSeen > LAST_SEEN_WRITE_MS) {
      await setPhoneLastSeen(env.DB, phone.id, now);
      phone.lastSeen = now;
    }
  } catch (e) {
    console.error(`phone ${phone.id}: presence not recorded`, e);
  }
}

// ── attach / use it here / detach / delete ──────────────────────────────────
/** True while a run holds `clickerId` and that Clicker serves `phoneId` (the run is on this phone). */
async function runOnPhone(env: Env, clickerId: string, phoneId: string): Promise<boolean> {
  return (await getActivePhoneId(env.DB, clickerId)) === phoneId && (await hubFor(env, clickerId).busy());
}

/**
 * Attach Clicker: links the phone to `clickerId` (attach "pending" until Bluetooth is connected, unless it was already
 * attached to this Clicker) and makes it the phone the Clicker serves. A phone moving from another hub has its sockets
 * there closed with 4005 so it reconnects to the new one. not_found for an unknown phone or Clicker; busy while a run
 * holds the target Clicker, or a run on this phone holds its current one.
 */
export async function attachPhone(env: Env, phoneId: string, clickerId: string): Promise<RigStatus> {
  const phone = await phoneOr404(env, phoneId);
  if (clickerId.startsWith(PHONE_HUB_PREFIX) || !(await getClicker(env.DB, clickerId))) throw new HubError("not_found", "That Phonepilot Keyboard isn't in your account any more.");
  const target = hubFor(env, clickerId);
  if (await target.busy()) throw busy();
  if (phone.clickerId !== clickerId) {
    if (phone.clickerId && (await runOnPhone(env, phone.clickerId, phone.id))) throw busy();
    const from = hubOf(env, phone);
    await setPhoneClicker(env.DB, phone.id, clickerId, "pending");
    await from.phoneLeft(phone.id, CLOSE_MOVED);
  } else if (phone.attachState === null) {
    await setPhoneClicker(env.DB, phone.id, clickerId, "pending");
  }
  return useOn(env, clickerId, phone.id, true);
}

/**
 * Use it here: the phone's Clicker serves this phone now (set_mode across kinds; select_phone on fw ≥ 0.3.0; same kind
 * on older firmware → 409 "Update the Clicker…"). needs_clicker when the phone has none; busy during a run.
 */
export async function useClickerFor(env: Env, phoneId: string): Promise<RigStatus> {
  const phone = await phoneOr404(env, phoneId);
  if (!phone.clickerId) throw new HubError("needs_clicker", NEEDS_CLICKER);
  return useOn(env, phone.clickerId, phone.id, false);
}

/**
 * Detach: the phone has no Clicker any more (server side only; the bond stays on the Clicker). When it was the served
 * phone, the Clicker serves none ("not attached"). Its sockets on the Clicker's hub close with 4005 and it lands on its
 * own hub. busy while a run on this phone holds the Clicker. Returns the status of the phone's own hub.
 */
export async function detachPhone(env: Env, phoneId: string): Promise<RigStatus> {
  const phone = await phoneOr404(env, phoneId);
  const clickerId = phone.clickerId;
  if (clickerId) {
    if (await runOnPhone(env, clickerId, phone.id)) throw busy();
    await setPhoneClicker(env.DB, phone.id, null, null);
    await hubFor(env, clickerId).phoneLeft(phone.id, CLOSE_MOVED);
  }
  return hubOf(env, { id: phone.id, clickerId: null }).phonesChanged();
}

/**
 * Deletes a phone: its row (and its legacy rig_phones row), its sockets close with 4004 (the token is dead), its own
 * hub is wiped. When it was the served phone the Clicker serves none ("Clicker · not attached"): no automatic switch to
 * another phone, so nothing changes mode behind the user's back. Runs keep phone_id/phone_name. busy during its run.
 */
export async function deletePhone(env: Env, phoneId: string): Promise<void> {
  const phone = await phoneOr404(env, phoneId);
  if (phone.clickerId && (await runOnPhone(env, phone.clickerId, phone.id))) throw busy();
  await deletePhoneRow(env.DB, phone.id);
  if (phone.clickerId) await hubFor(env, phone.clickerId).phoneLeft(phone.id, CLOSE_REMOVED);
  await hubOf(env, { id: phone.id, clickerId: null }).forget();
}

export async function renamePhone(env: Env, phoneId: string, name: string): Promise<void> {
  const phone = await phoneOr404(env, phoneId);
  await renamePhoneRow(env.DB, phone.id, name);
  await hubOf(env, phone).phonesChanged();
}

/**
 * PUT /api/phones/:phoneId/hands: whether the hub may switch this iPhone's AssistiveTouch on and off itself. Turning it
 * off also drops a pending hands off on the hub (the roster reload carries the setting there).
 */
export async function setHandsAuto(env: Env, phoneId: string, auto: boolean): Promise<void> {
  const phone = await phoneOr404(env, phoneId);
  if (phone.platform !== "ios") throw new HubError("unsupported_on_platform", "Only iPhones need AssistiveTouch for the Phonepilot Keyboard.");
  await setPhoneHandsAuto(env.DB, phone.id, auto);
  await hubOf(env, phone).phonesChanged();
}

// ── Clickers created and re-keyed from a phone ───────────────────────────────
/**
 * True when the phone's current Clicker can be handed out again as its "new" Clicker: created for setup, never came
 * online (no stored hello, and its hub never accepted a bridge socket), and no other phone is attached to it.
 */
async function reusableClicker(env: Env, phone: PhoneRow): Promise<string | null> {
  const clickerId = phone.clickerId;
  if (!clickerId || !(await isUnusedSetupClicker(env.DB, clickerId, phone.id))) return null;
  // Belt and braces for a hello whose D1 write failed: the hub records lastSeen as soon as a bridge socket is accepted.
  const { bridge } = await hubFor(env, clickerId).status();
  return bridge.online || bridge.lastSeen !== null ? null : clickerId;
}

/**
 * A brand-new Clicker set up from a phone (POST /app/clickers) or from the computer for a phone (POST
 * /api/phones/:phoneId/clickers): a rigs row with a fresh bridge token, attached to the phone (pending) and serving it.
 * The token is returned once, with the Worker origin, for setup `set_server`. When the phone's current Clicker was
 * created for setup and never came online, and no other phone is attached to it, that Clicker is reused instead (same
 * id, fresh token), so a setup begun on one side and finished on the other leaves one Clicker. busy during a run.
 */
export async function newClickerFor(env: Env, phone: PhoneRow, origin: string): Promise<AppNewClickerResponse> {
  if (phone.clickerId && (await runOnPhone(env, phone.clickerId, phone.id))) throw busy();
  const reuse = await reusableClicker(env, phone);
  if (reuse) {
    const bridgeToken = newToken();
    // New hash first, so a Clicker connecting with the old token in between is refused; then drop any open socket.
    if (!(await setBridgeTokenHash(env.DB, reuse, await sha256Hex(bridgeToken)))) throw new HubError("not_found", "That Phonepilot Keyboard isn't in your account any more.");
    const hub = hubFor(env, reuse);
    await hub.dropBridge();
    if (phone.attachState === null) await setPhoneClicker(env.DB, phone.id, reuse, "pending");
    await setActivePhoneRow(env.DB, reuse, phone.id, phone.platform);
    await hub.phonesChanged();
    return { clickerId: reuse, bridgeToken, origin };
  }
  const clickerId = newId();
  const bridgeToken = newToken();
  await insertClicker(env.DB, { id: clickerId, platform: phone.platform, bridgeTokenHash: await sha256Hex(bridgeToken), createdAt: Date.now(),
    activePhoneId: phone.id });
  const from = hubOf(env, phone);
  await setPhoneClicker(env.DB, phone.id, clickerId, "pending");
  await from.phoneLeft(phone.id, CLOSE_MOVED);
  await hubFor(env, clickerId).phonesChanged();
  return { clickerId, bridgeToken, origin };
}

/** A fresh bridge token for the phone's Clicker (the old one stops working; its open socket is closed with 4001). */
export async function rotateBridgeToken(env: Env, phone: PhoneRow): Promise<string> {
  if (!phone.clickerId) throw new HubError("needs_clicker", NEEDS_CLICKER);
  // New hash first, so a Clicker reconnecting with the old token in between is refused; then drop the open socket.
  const bridgeToken = newToken();
  if (!(await setBridgeTokenHash(env.DB, phone.clickerId, await sha256Hex(bridgeToken)))) throw new HubError("not_found", "That Phonepilot Keyboard isn't in your account any more.");
  await hubFor(env, phone.clickerId).dropBridge();
  return bridgeToken;
}

// ── which phone a task runs on ───────────────────────────────────────────────
/**
 * The phone a task / routine / command is for and the Clicker that serves it now. phoneId (new) or rigId (legacy: that
 * Clicker's served phone). needs_clicker when the phone has no Clicker or its Clicker serves another phone.
 */
export async function servedPhone(env: Env, target: { phoneId?: string | undefined; rigId?: string | undefined }): Promise<{ phone: PhoneRow; clickerId: string }> {
  let phone: PhoneRow | null;
  if (target.phoneId) {
    phone = await phoneOr404(env, target.phoneId);
  } else if (target.rigId) {
    const clicker = await getClicker(env.DB, target.rigId);
    if (!clicker) throw new HubError("not_found", "That Phonepilot Keyboard isn't in your account any more.");
    phone = clicker.activePhoneId ? await getPhone(env.DB, clicker.activePhoneId) : null;
    if (!phone || phone.clickerId !== clicker.id) throw new HubError("needs_clicker", "No phone is using this Phonepilot Keyboard. Tap Use it here on a phone first.");
  } else {
    throw new HubError("bad_request", "Choose a phone.");
  }
  if (!phone.clickerId) throw new HubError("needs_clicker", NEEDS_CLICKER);
  if ((await getActivePhoneId(env.DB, phone.clickerId)) !== phone.id) {
    throw new HubError("needs_clicker", `The Phonepilot Keyboard is on another phone. Tap Use it here on ${phone.name}, then try again.`);
  }
  return { phone, clickerId: phone.clickerId };
}

// ── summaries ───────────────────────────────────────────────────────────────
const maxOf = (a: number | null | undefined, b: number | null | undefined): number | null =>
  a == null ? (b ?? null) : b == null ? a : Math.max(a, b);

function activityText(run: Run, recipeName: string | null): string {
  return run.prompt ?? recipeName ?? run.summary ?? (run.kind === "recipe" ? "Routine" : "Task");
}

/** One phone as the website shows it, from its D1 row, its hub's live status and its newest run. */
export function summarize(p: PhoneRow, st: RigStatus | null, last: { run: Run; recipeName: string | null } | undefined): PhoneSummary {
  const entry = st?.phones?.find((x) => x.id === p.id);
  const served = st?.phones?.find((x) => x.active) ?? null;
  let clicker: PhoneSummary["clicker"];
  if (!p.clickerId) {
    clicker = { state: "none", online: false, connected: false };
  } else {
    const fw = st?.clicker?.fw;
    const features = st?.clicker?.features ?? clickerFeatures(fw);
    const state = p.attachState === "pending" ? "pending" : served?.id === p.id ? "here" : "elsewhere";
    const sameKindElsewhere = !!served && served.id !== p.id && served.platform === p.platform;
    const needsUpdate = !features.selectPhone && (sameKindElsewhere || (p.platform === "ios" && p.attachState === "pending"));
    clicker = { state, id: p.clickerId, name: st?.clicker?.name ?? clickerDisplayName(null, null), online: st?.bridge.online ?? false,
      connected: entry?.clickerConnected ?? false, features,
      ...(state === "elsewhere" ? { onPhone: served ? { id: served.id, name: served.name } : null } : {}),
      ...(fw !== undefined ? { fw } : {}), ...(needsUpdate ? { updateTo: UPDATE_TO } : {}) };
  }
  return {
    id: p.id, name: p.name, platform: p.platform, createdAt: p.createdAt, online: entry?.online ?? false,
    lastSeen: maxOf(entry?.lastSeen, p.lastSeen), hubId: hubIdOf(p), setup: p.setup,
    onboarding: p.setup.ready?.state !== "done" && !p.clickerId, clicker,
    activeRunId: st && p.clickerId && served?.id === p.id ? st.activeRunId : null, paused: st?.paused ?? false,
    lastActivity: last ? { runId: last.run.id, text: activityText(last.run, last.recipeName), status: last.run.status, at: last.run.startedAt } : null,
    ...unattendedSummary(p, st),
  };
}

/**
 * The unattended fields of PhoneSummary, from the hub's RigStatus (the website mirrors this mapping in its own copy):
 *   screen    = RigStatus.phones[me].screen ?? "unknown"
 *   unlock    = { supported: the phone has a Clicker && RigStatus.clicker.features.unlock (fw ≥ UNLOCK_FW),
 *                 saved: RigStatus.phones[me].passcode ?? false }
 *   autoShare = android → "not_needed"; ios → RigStatus.phones[me].shareLearned ? "ready" : "needs_learning"
 *   bringUp   = RigStatus.bringUp when its phoneId is this phone, else null
 *   hands     = android → null; ios → { auto: the phone's own setting (D1 hands_auto, else RigStatus.phones[me].handsAuto),
 *               state: RigStatus.phones[me].hands ?? "unknown" }
 */
export function unattendedSummary(p: { id: string; platform: PhoneRow["platform"]; clickerId: string | null; handsAuto?: boolean },
  st: RigStatus | null): Pick<PhoneSummary, "screen" | "unlock" | "autoShare" | "bringUp" | "hands"> {
  const entry = st?.phones?.find((x) => x.id === p.id);
  const supported = !!p.clickerId && !!(st?.clicker?.features ?? clickerFeatures(st?.bridge.fw)).unlock;
  return {
    screen: entry?.screen ?? "unknown",
    unlock: { supported, saved: entry?.passcode ?? false },
    autoShare: p.platform === "android" ? "not_needed" : entry?.shareLearned ? "ready" : "needs_learning",
    bringUp: st?.bringUp?.phoneId === p.id ? st.bringUp : null,
    hands: p.platform === "ios" ? { auto: p.handsAuto ?? entry?.handsAuto ?? false, state: entry?.hands ?? "unknown" } : null,
  };
}

async function hubStatuses(env: Env, hubIds: string[]): Promise<Map<string, RigStatus | null>> {
  const unique = [...new Set(hubIds)];
  const statuses = await Promise.all(unique.map((id) => hubFor(env, id).status().catch((e: unknown) => {
    console.error(`hub ${id}: status failed`, e);
    return null;
  })));
  return new Map(unique.map((id, i) => [id, statuses[i] ?? null]));
}

export async function phoneSummaries(env: Env, phones: PhoneRow[]): Promise<PhoneSummary[]> {
  const [statuses, last] = await Promise.all([hubStatuses(env, phones.map(hubIdOf)), lastRunsByPhone(env.DB, phones.map((p) => p.id))]);
  return phones.map((p) => summarize(p, statuses.get(hubIdOf(p)) ?? null, last.get(p.id)));
}

export async function phoneSummary(env: Env, phoneId: string): Promise<PhoneSummary> {
  return (await phoneSummaries(env, [await phoneOr404(env, phoneId)]))[0]!;
}

/** Every Clicker of the account, oldest first, with its live state and the phones attached to it. */
export async function clickerSummaries(env: Env): Promise<ClickerSummary[]> {
  const [clickers, phones] = await Promise.all([listClickers(env.DB), listPhones(env.DB)]);
  const statuses = await hubStatuses(env, clickers.map((c) => c.id));
  return clickers.map((c) => {
    const st = statuses.get(c.id) ?? null;
    const fw = st?.bridge.fw ?? c.fw ?? undefined;
    const hw = st?.clicker?.hw ?? c.hw ?? undefined;
    const phoneIds = phones.filter((p) => p.clickerId === c.id).map((p) => p.id);
    return {
      id: c.id, name: st?.clicker?.name ?? clickerDisplayName(c.clickerName, null), online: st?.bridge.online ?? false,
      lastSeen: st?.bridge.lastSeen ?? null, ...(fw !== undefined ? { fw } : {}), ...(st?.bridge.mode ? { mode: st.bridge.mode } : {}),
      bleConnected: st?.bridge.bleConnected ?? false,
      activePhoneId: c.activePhoneId && phoneIds.includes(c.activePhoneId) ? c.activePhoneId : null,
      phoneIds, features: clickerFeatures(fw), ...(hw ? { hw } : {}),
    };
  });
}
