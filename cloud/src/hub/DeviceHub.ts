// Lane C. One hub per Clicker (DO name = rigs.id), plus one per phone that has no Clicker (DO name "phone:<phoneId>",
// decisions D-4). It holds the bridge, phone and UI WebSockets and serializes commands and frame requests.
// A Clicker hub's phones are the phones attached to it (phones.clicker_id); every one of them may hold a socket (tagged
// with its phone id), but only the ACTIVE phone (rigs.active_phone_id, the one the Clicker serves) gets requests (frames,
// trees, waits, gallery saves, launches, clipboard); the others idle. A phone-only hub has that one phone, no bridge
// (commands fail bridge_offline) and never runs tasks.
import {
  BridgeEvent, BridgeHello, type ClickerHw, clickerFeatures, ClipboardRequest, ClipboardSet, CmdEnvelope, CommandInput, type DeviceAck,
  DeviceAck as DeviceAckSchema, type Frame, FrameError, FrameOptions, FrameRequest, FrameResponse, HUB_CLOSE, HubError, MODE_FOR_PLATFORM,
  PhoneAck, PhoneHello, type Platform, PointerMode, RigStatus, RunEvent, type SetupProgress, type StoredRunEvent, type UiMessage,
  type ApprovalState, type CreateApprovalRequest, LaunchRequest, LaunchResponse, SaveImageRequest, SaveImageResponse, TreeError, TreeOptions,
  TreeRequest, TreeResponse, type TreeSnapshot, WaitRequest, WaitResponse, type WaitTextResult,
  type BringUp, type BringUpStep, type DeviceCommand, type DeviceCommandInput, fwAtLeast, LiveFrameRequest, MAX_JPEG_BYTES, type OcrBox,
  PhoneState, UNLOCK_FW, type UserAction, type UserActions, WakeRequest, WakeResponse,
} from "@phonepilot/contracts";
import {
  BRING_UP_TIMING, GO_HOME, IOS_HANDS, iosRunShortcutSequence, KEEP_AWAKE, LOCK, needsEnter, openAppSequence, runSequence, type Sequence,
  SHARE_TEXT, SHEET_OUTSIDE_TAP, SHEET_SWIPE_DOWN, UNLOCK_STOP_AFTER,
} from "@phonepilot/core";
import { DurableObject } from "cloudflare:workers";
import { ulid } from "ulid";
import {
  type AttachState, clearActivePhoneIf, decideApprovalRow, getClicker, getPhone, getRun, insertApproval, insertRunEvent, isTerminal,
  listClickerPhones, markAttached, phoneIdOfHub, type PhoneRow, runTaskText, setActivePhoneRow, setClickerHello, setPhonePlatform, setPhoneSharePoint,
  setPhoneUnlockEnter, setRigPlatform, setRunStatusIf,
} from "../db.js";
import { ApprovalBook, DEFAULT_WAIT_MS, MAX_WAIT_MS } from "./approvals.js";
import type { Env } from "../env.js";
import { type BringUpHost, type BringUpOptions, type BringUpTiming, runBringUp, runUnlock, type WakeAnswer } from "./bringUp.js";
import { decodeBase64, FRAME_BASE_MS, storeFrame } from "./frames.js";
import { ACK_BASE_MS, ackTimeoutMs, Pending } from "./pending.js";
import { clickerDisplayName, IDLE_RUN, nameFromHello, nextUiRun, type UiCommand, uiCommand, type UiRunState, UiThrottle } from "./ui.js";
import {
  centreOf, findText, isSecretCommand, minutesUntilNextTry, pushUserAction, recentTries, type ScreenInfo, screenInfo, screenOf, sheetStop, TEXT,
  userAction,
} from "./unattended.js";

export type SocketRole = "bridge" | "phone" | "ui";
export const ROLE_HEADER = "X-Hub-Role";
export const RIG_HEADER = "X-Rig-Id";
/**
 * Which phone (phones.id) a socket belongs to; set by the Worker after token auth. Required for a phone socket; on a UI
 * socket it marks the socket as opened for that phone (/api/phones/:id/ws), so it is closed when the phone moves away.
 */
export const PHONE_HEADER = "X-Hub-Phone-Id";
/** Close code sent to a bridge or phone socket that a newer connection replaced. */
export const CLOSE_REPLACED = HUB_CLOSE.replaced;
/** Close code for a bridge socket whose token was rotated (POST /app/bridge-token); it must reconnect with the new token. */
export const CLOSE_TOKEN_ROTATED = HUB_CLOSE.tokenRotated;
/** Close code for a phone or bridge socket that didn't answer a request in time (frame or ack): treated as half-open. */
export const CLOSE_NO_REPLY = HUB_CLOSE.noReply;
/** Close code for a phone or bridge socket that sent nothing, not even "ping", for IDLE_MS. */
export const CLOSE_IDLE = HUB_CLOSE.idle;
/** Close code for a socket whose phone (or whole Clicker) was deleted; its token no longer works. */
export const CLOSE_REMOVED = HUB_CLOSE.removed;
/** Close code for a phone (and its UI sockets) that moved to another hub: reconnect with the same token / URL. */
export const CLOSE_MOVED = HUB_CLOSE.moved;
/** The phone apps ping every 10 s and the firmware every 20 s; a socket silent this long is treated as gone. */
export const IDLE_MS = 30_000;
/** Commands per second per Clicker from the AI (and routines); the person has a budget of their own. */
export const RATE_LIMIT = 10;
/** Commands per second per Clicker from the person (remote control on the website, the phone's test tap). */
export const PERSON_RATE_LIMIT = 10;
/** A live frame (remote control) that takes longer fails timeout; the phone socket stays open. */
export const LIVE_FRAME_MS = 4_000;
/** Where a command comes from: the AI or a routine (paused applies), the person, or the hub itself (bring-up, mode sync). */
export type CommandSource = "ai" | "person" | "hub";
/** How long the phone gets to save a screenshot to its gallery. */
export const SAVE_IMAGE_MS = 15_000;
/** How long the phone gets to open an app by name. */
export const LAUNCH_MS = 10_000;
/** The cached roster is reloaded from D1 at least this often. */
export const ROSTER_TTL_MS = 30_000;
/** "Use it here" between two phones of the same kind needs select_phone (fw ≥ 0.3.0). */
export const SAME_KIND_TEXT = "Update the Phonepilot Keyboard to 0.3.0 to switch between two iPhones (or two Android phones).";

/**
 * iPhone hands (AssistiveTouch on while Phonepilot works): after an AI run or routine ends, or the person's remote
 * control goes quiet, the hub waits this long before running "Phonepilot Hands Off"; new work in between keeps them on.
 */
export const HANDS_OFF_GRACE_MS = 20_000;
/** Remote control counts as over once the person has sent no command for this long (then HANDS_OFF_GRACE_MS more). */
export const HANDS_PERSON_IDLE_MS = 60_000;
/** A hands off that is due while a bring-up, unlock or hands switch runs is tried again this much later. */
const HANDS_RETRY_MS = 5_000;
/**
 * The iPhone app's setup report while its attach sheet waits for AssistiveTouch before the test tap (step test_tap,
 * state active; apps/ios/PhoneBridgeKit/Sources/PhoneBridgeKit/AttachFlow.swift testTap()). The hub answers it with
 * hands on (handsForSetup).
 */
export const ASSISTIVE_WAIT_DETAIL = "Waiting for AssistiveTouch";

/** WaitRequest without the envelope: what waitText accepts (plus runId), with the contract defaults. */
export const WaitOptions = WaitRequest.omit({ t: true, id: true });

export { MODE_FOR_PLATFORM };

/** Phone capabilities from its hello that change what the hub may ask of it (absent = false, e.g. iOS). */
interface PhoneCaps { events: boolean; saveImage: boolean; launch: boolean; wake?: boolean }

/**
 * What one phone's hello said, and when it was last heard from. state = its last PhoneState / wake answer (caps.wake);
 * it is dropped when the phone's socket goes, so an offline phone's screen is unknown.
 */
interface PhoneInfo { platform?: Platform; screen?: { w: number; h: number }; appVer?: string; caps?: PhoneCaps; lastSeen: number | null;
  state?: ScreenInfo }

/** One of the hub's phones as D1 knows it (phones). unlockEnter / sharePoint: migrations/0005 (never the code itself). */
interface RosterPhone { id: string; name: string; platform: Platform; attach: AttachState | null; setup: SetupProgress;
  unlockEnter?: boolean | null; sharePoint?: { x: number; y: number } | null;
  /** migrations/0006: the hub may switch this iPhone's AssistiveTouch itself (absent = false, the default: only when the owner turned it on). */
  handsAuto?: boolean }

/** What the Clicker's last hello and events said. secrets (fw ≥ UNLOCK_FW): the phones it holds an unlock code for. */
interface BridgeState { fw?: string; mode?: PointerMode; bleConnected: boolean; lastSeen: number | null; mac?: string;
  hw?: ClickerHw; activePhone?: string | null; peerPhone?: string | null; phones?: string[]; secrets?: string[] }

interface HubState {
  rigId: string | null;
  paused: boolean;
  activeRunId: string | null;
  bridge: BridgeState;
  /** Per phone, keyed by phones.id. */
  phones: Record<string, PhoneInfo>;
  /** The hub's phones from D1 (names, platforms, attach and setup state), cached; null until loaded. */
  roster: RosterPhone[] | null;
  /** When the roster was loaded; it is reloaded after ROSTER_TTL_MS (D1 can change under the hub, e.g. the phone reset). */
  rosterAt: number | null;
  /** The phone the Clicker serves (rigs.active_phone_id), cached with the roster; on a phone-only hub, its phone. */
  activePhoneId: string | null;
  /** The Clicker's row (null on a phone-only hub, or when the rig row is gone), cached with the roster. */
  clicker: { name: string | null; fw: string | null; hw: ClickerHw | null } | null;
  /** A pointer mode set by hand (a set_mode command): wins over the active phone's mode until the next phone switch. */
  modeOverride: PointerMode | null;
  /** What the Clicker's screen shows for the run this hub holds (or held last). */
  ui: UiRunState;
  /** Per run: what the person did on the phone since the AI's last request (USER_ACTIONS_HEADER), oldest first. */
  userActions: Record<string, UserAction[]>;
  /** Per phone: when the unlock code was typed (UNLOCK_MAX_ATTEMPTS per UNLOCK_WINDOW_MS, whoever asked). */
  unlockTries: Record<string, number[]>;
  /**
   * Per phone: unlock tries in a row not followed by evidence that the phone opened (the stop after failures,
   * UNLOCK_STOP_AFTER; bringUp.ts says what counts). Absent = 0. Cleared by saving (or forgetting) the code, by the phone
   * reporting locked:false, or by its socket coming online after being offline (a phone without caps.wake).
   */
  unlockFails: Record<string, number>;
  /** Per phone: when the automatic bring-up last ran (at most once per BRING_UP_TIMING.autoCooldownMs). */
  autoBringUpAt: Record<string, number>;
  /**
   * Per phone: the owner locked it (POST …/lock), so no keep-awake is sent until the owner acts on it again (a command,
   * Wake, Unlock) or a task other than `runId` (the one running when it was locked) uses it.
   */
  keepAwakeOff: Record<string, { runId: string | null }>;
  /**
   * Hands, per iPhone: AssistiveTouch as the hub last left it by running the owner's "Phonepilot Hands On" / "Hands Off"
   * Shortcut (absent = unknown; a switch that failed half-way is unknown). Only the hub's own switches and the setup's
   * landed test tap set it: iOS doesn't tell the hub.
   */
  hands: Record<string, "on" | "off">;
  /** Per iPhone: when hands off is due (the DO alarm runs it). Dropped when new work starts on the phone. */
  handsOffAt: Record<string, number>;
  /** Per iPhone: the run whose start already did hands on (or found nothing to do), so it never runs mid-run. */
  handsRun: Record<string, string>;
  /** Per iPhone: the person's last command (remote control); hands off waits HANDS_PERSON_IDLE_MS after it. */
  personAt: Record<string, number>;
}

/**
 * A bring-up or an explicit unlock running on a hub (one at a time). While it runs the person's commands are refused
 * (busy) and the AI's wait, so nothing lands between the prompt keys and the code.
 */
interface UnattendedOp {
  /** hands: the hub runs the hands Shortcut on an iPhone (handsOn / handsOff). */
  kind: "bring_up" | "unlock" | "hands";
  phoneId: string;
  phoneName: string;
  startedAt: number;
  done: Promise<void>;
  /** Set by stop() (paused) or once past the deadline (timeout): the op throws it at its next step. */
  abort: HubError | null;
  /** RigStatus.bringUp (bring-ups only), shown from the first step on. */
  info: BringUp | null;
  shown: boolean;
}

/** Stored on the bridge socket: what the hub already asked this connection for (each at most once per target). */
interface BridgeAttachment { modeSent?: PointerMode; selectSent?: string }

/** A live frame: the JPEG bytes and what the headers say. Nothing of it is stored. */
export interface LiveFrame { jpeg: Uint8Array; w: number; h: number; ts: number }

const initialState = (): HubState => ({ rigId: null, paused: false, activeRunId: null, bridge: { bleConnected: false, lastSeen: null },
  phones: {}, roster: null, rosterAt: null, activePhoneId: null, clicker: null, modeOverride: null, ui: { ...IDLE_RUN }, userActions: {},
  unlockTries: {}, unlockFails: {}, autoBringUpAt: {}, keepAwakeOff: {}, hands: {}, handsOffAt: {}, handsRun: {}, personAt: {} });

const phoneTag = (phoneId: string): string => `phone:${phoneId}`;
const rosterPhone = (p: PhoneRow): RosterPhone => ({ id: p.id, name: p.name, platform: p.platform, attach: p.attachState, setup: p.setup,
  unlockEnter: p.unlockEnter, sharePoint: p.sharePoint, handsAuto: p.handsAuto });
const uiTag = (phoneId: string): string => `ui-phone:${phoneId}`;

export class DeviceHub extends DurableObject<Env> {
  /** Ack timeout base; tests lower it. */
  ackBaseMs = ACK_BASE_MS;
  /** Frame wait beyond settleMs (also the clipboard ack wait, and the tree / wait reply margin beyond maxSettleMs); tests lower it. */
  frameBaseMs = FRAME_BASE_MS;
  /** Wait for a save_image reply; tests lower it. */
  saveImageMs = SAVE_IMAGE_MS;
  /** Wait for a launch reply; tests lower it. */
  launchMs = LAUNCH_MS;
  /** Silence after which the phone / bridge socket is closed; tests lower them. */
  phoneIdleMs = IDLE_MS;
  bridgeIdleMs = IDLE_MS;
  /** Roster cache lifetime; tests lower it. */
  rosterTtlMs = ROSTER_TTL_MS;
  /** Live frame soft timeout; tests lower it. */
  liveFrameMs = LIVE_FRAME_MS;
  /** Bring-up timings; tests lower them. */
  bringUpTiming: BringUpTiming = { ...BRING_UP_TIMING };
  /** Multiplies the pauses inside key sequences (tests use a small value). */
  sequenceScale = 1;
  /** Hands off timings; tests lower them. */
  handsGraceMs = HANDS_OFF_GRACE_MS;
  handsIdleMs = HANDS_PERSON_IDLE_MS;
  protected readonly pending = new Pending();
  private queue: Promise<unknown> = Promise.resolve();
  /** Every command to the Clicker goes through this chain (one at a time), the AI's after its place in `queue`. */
  private clickerChain: Promise<unknown> = Promise.resolve();
  private recentSends: number[] = [];
  private personSends: number[] = [];
  /** Per phone: the live frame on its way (callers in the meantime share it). */
  private readonly liveInFlight = new Map<string, Promise<LiveFrame>>();
  /** The bring-up or explicit unlock running now (one per hub). */
  private op: UnattendedOp | null = null;
  /** Per phone: the iPhone app's last share-prompt report. */
  private readonly sharePrompts = new Map<string, { state: "shown" | "stopped"; at: number }>();
  /**
   * Phones whose socket just opened with no other socket of theirs open (they came online after being offline); taken
   * by their hello. In memory: a hibernation in between only loses evidence for the stop after failures (safe side).
   */
  private readonly cameOnline = new Set<string>();
  /** Per phone: when wake_req keep-awake was last sent. */
  private readonly keptAwakeAt = new Map<string, number>();
  /** Per iPhone: the hands on under way (callers in the meantime share it); true when it ran the Shortcut. */
  private readonly handsInFlight = new Map<string, Promise<boolean>>();
  /** Wakes everyone waiting for something a phone says (hello, state, wake, share prompt) or a socket going away. */
  private readonly signals = new Set<() => void>();
  protected approvals: ApprovalBook;
  private readonly uiThrottle = new UiThrottle();
  private uiTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    this.approvals = this.createSchema();
  }

  /** Creates the hub's tables (idempotent); also after forget() wiped them. */
  private createSchema(): ApprovalBook {
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS hub_state (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS run_seq (run_id TEXT PRIMARY KEY, seq INTEGER NOT NULL);`);
    return new ApprovalBook(this.ctx.storage.sql);
  }

  // ── state ────────────────────────────────────────────────────────────────
  protected state(): HubState {
    const row = this.ctx.storage.sql.exec<{ v: string }>("SELECT v FROM hub_state WHERE k = 'state'").toArray()[0];
    if (!row) return initialState();
    // Older shapes: `phone` (pre-multi-phone) and `platform` (the cached rigs.platform) are dropped.
    const { phone: _p, platform: _pl, ...stored } = JSON.parse(row.v) as Partial<HubState> & { phone?: unknown; platform?: unknown };
    const s = { ...initialState(), ...stored };
    s.roster = s.roster?.map((r) => ({ ...r, attach: r.attach ?? null, setup: r.setup ?? {} })) ?? null;
    s.userActions ??= {};
    s.unlockTries ??= {};
    s.unlockFails ??= {};
    s.autoBringUpAt ??= {};
    s.keepAwakeOff ??= {};
    s.hands ??= {};
    s.handsOffAt ??= {};
    s.handsRun ??= {};
    s.personAt ??= {};
    return s;
  }

  protected update(fn: (s: HubState) => void, notify = true): HubState {
    const s = this.state();
    fn(s);
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO hub_state (k, v) VALUES ('state', ?)", JSON.stringify(s));
    if (notify) this.broadcastStatus();
    return s;
  }

  protected rigId(): string {
    return this.ctx.id.name ?? this.state().rigId ?? this.ctx.id.toString();
  }

  /** The phone of a phone-only hub ("phone:<id>"), or null on a Clicker hub. */
  private ownPhoneId(): string | null {
    return phoneIdOfHub(this.rigId());
  }

  private isClickerHub(): boolean {
    return this.ownPhoneId() === null;
  }

  /** The firmware version the Clicker runs (its last hello, else what D1 remembers). */
  private fw(s: HubState = this.state()): string | undefined {
    return s.bridge.fw ?? s.clicker?.fw ?? undefined;
  }

  /** The active phone's platform (from D1), falling back to its hello. */
  protected async platform(): Promise<Platform | null> {
    const s = await this.ensureRoster().catch(() => this.state());
    const active = this.activeId(s);
    if (!active) return null;
    return s.roster?.find((p) => p.id === active)?.platform ?? s.phones[active]?.platform ?? null;
  }

  /**
   * Loads the hub's phones, its served phone and the Clicker's row from D1 when not cached, when the cache is older than
   * rosterTtlMs, or when `force`. Sockets of phones no longer on this hub (moved or deleted behind its back, e.g. by
   * the phone reset script) are closed with 4005: they reconnect to their new hub, or are refused if deleted.
   * Throws on a D1 failure.
   */
  protected async ensureRoster(force = false): Promise<HubState> {
    const s = this.state();
    const now = Date.now();
    if (s.roster && !force && s.rosterAt !== null && now - s.rosterAt < this.rosterTtlMs) return s;
    const own = this.ownPhoneId();
    let next: HubState;
    if (own) {
      const phone = await getPhone(this.env.DB, own);
      const mine = phone && phone.clickerId === null ? [phone] : [];
      next = this.update((st) => {
        st.roster = mine.map(rosterPhone);
        st.rosterAt = now;
        st.activePhoneId = mine[0]?.id ?? null;
        st.clicker = null;
      }, false);
    } else {
      const rigId = this.rigId();
      const [phones, clicker] = await Promise.all([listClickerPhones(this.env.DB, rigId), getClicker(this.env.DB, rigId)]);
      next = this.update((st) => {
        st.roster = phones.map(rosterPhone);
        st.rosterAt = now;
        const active = clicker?.activePhoneId ?? null;
        st.activePhoneId = active && phones.some((p) => p.id === active) ? active : null;
        st.clicker = clicker ? { name: clicker.clickerName, fw: clicker.fw, hw: clicker.hw } : null;
      }, false);
    }
    this.closeOrphans(next);
    // Phones may have left (detach, delete, the reset script): the Clicker's own filter must follow. Fire and forget —
    // syncSelection only sends a command when something changed.
    // Only when the Clicker is already in the right mode (or no phone is served); a mode switch syncs on the next hello.
    // Computed from the state just loaded (desiredMode() would reload the roster again and recurse).
    if (!own) {
      const active = this.activeId(next);
      const platform = active ? (next.roster?.find((p) => p.id === active)?.platform ?? next.phones[active]?.platform) : undefined;
      const want = next.modeOverride ?? (platform ? MODE_FOR_PLATFORM[platform] : null);
      if (!want || want === next.bridge.mode) {
        this.syncSelection().catch((e: unknown) => console.warn(`clicker ${this.rigId()}: select sync failed`, e));
      }
    }
    return next;
  }

  /** Closes (4005) phone and per-phone UI sockets whose phone is not on this hub's roster any more. */
  private closeOrphans(s: HubState): void {
    const known = new Set((s.roster ?? []).map((p) => p.id));
    for (const ws of this.ctx.getWebSockets()) {
      const tag = this.ctx.getTags(ws).find((t) => t.startsWith("phone:") || t.startsWith("ui-phone:"));
      if (!tag) continue;
      const id = tag.slice(tag.indexOf(":") + 1);
      if (known.has(id)) continue;
      if (tag.startsWith("phone:")) this.socketGone(ws, "phone");
      try { ws.close(CLOSE_MOVED, "moved: reconnect"); } catch { /* already closed */ }
    }
  }

  /** ensureRoster for paths that must keep working when D1 is briefly unavailable (status, socket accept). */
  private async tryRoster(force = false): Promise<void> {
    try { await this.ensureRoster(force); } catch (e) { console.error(`hub ${this.rigId()}: could not load phones`, e); }
  }

  /** The phone requests go to: the Clicker's served phone, or a phone-only hub's own phone. */
  private activeId(s: HubState): string | null {
    return s.activePhoneId;
  }

  /**
   * A phone socket accepted before phones had ids has no phone:<id> tag, so it can never be the active phone's socket.
   * Close it with 4003 (the apps reconnect at once) so it comes back tagged.
   */
  private dropUntaggedPhones(): void {
    for (const ws of this.ctx.getWebSockets("phone")) {
      if (this.phoneIdOf(ws) !== null) continue;
      try { ws.close(CLOSE_IDLE, "reconnect: hub updated"); } catch { /* already closed */ }
    }
  }

  private phoneIdOf(ws: WebSocket): string | null {
    const tag = this.ctx.getTags(ws).find((t) => t.startsWith("phone:"));
    return tag ? tag.slice("phone:".length) : null;
  }

  /** The open socket with this tag ("bridge", "ui", or phoneTag(id)). */
  protected socket(tag: string): WebSocket | null {
    return this.ctx.getWebSockets(tag).find((ws) => ws.readyState === WebSocket.OPEN) ?? null;
  }

  /** The open socket of `phoneId` (default: the active phone), or null (an online phone that isn't active never gets run requests). */
  protected async activePhoneSocket(phoneId?: string): Promise<{ ws: WebSocket; info: PhoneInfo | undefined } | null> {
    this.dropUntaggedPhones();
    const s = await this.ensureRoster().catch(() => this.state());
    const id = phoneId && s.roster?.some((p) => p.id === phoneId) ? phoneId : phoneId ? null : this.activeId(s);
    const ws = id ? this.socket(phoneTag(id)) : null;
    return ws && id ? { ws, info: s.phones[id] } : null;
  }

  private lastSeen(tag: string, stored: number | null): number | null {
    let best = stored;
    for (const ws of this.ctx.getWebSockets(tag)) {
      const t = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? null;
      if (t !== null && (best === null || t > best)) best = t;
    }
    return best;
  }

  /**
   * True when `phone` is the one the Clicker serves, and the Clicker is online, connected over Bluetooth, in this
   * phone's mode, and (fw ≥ 0.3.0, when the Clicker reports which phone it serves or is connected to) serving this phone.
   */
  private clickerConnected(s: HubState, phone: RosterPhone): boolean {
    if (!this.isClickerHub() || phone.id !== s.activePhoneId) return false;
    if (this.socket("bridge") === null || !s.bridge.bleConnected) return false;
    if (s.bridge.mode !== MODE_FOR_PLATFORM[phone.platform]) return false;
    if (clickerFeatures(this.fw(s)).selectPhone) {
      const reported = s.bridge.peerPhone ?? s.bridge.activePhone ?? null;
      if (reported !== null && reported !== phone.id) return false;
    }
    return true;
  }

  /** `phone` is the active phone; `phones` every phone of the hub (when the roster is loaded); `clicker` the hub's Clicker. */
  private currentStatus(): RigStatus {
    this.dropUntaggedPhones();
    const s = this.state();
    const clickerHub = this.isClickerHub();
    const bridgeOnline = clickerHub && this.socket("bridge") !== null;
    const active = this.activeId(s);
    const info = active ? s.phones[active] : undefined;
    const phoneLastSeen = (id: string) => this.lastSeen(phoneTag(id), s.phones[id]?.lastSeen ?? null);
    const fw = this.fw(s);
    return RigStatus.parse({
      rigId: this.rigId(), paused: s.paused, activeRunId: s.activeRunId,
      bridge: { online: bridgeOnline, fw: clickerHub ? s.bridge.fw : undefined, mode: clickerHub ? s.bridge.mode : undefined,
        bleConnected: bridgeOnline && s.bridge.bleConnected, lastSeen: clickerHub ? this.lastSeen("bridge", s.bridge.lastSeen) : null },
      phone: { online: active ? this.socket(phoneTag(active)) !== null : false, platform: info?.platform ?? s.roster?.find((p) => p.id === active)?.platform,
        screen: info?.screen, appVer: info?.appVer, lastSeen: active ? phoneLastSeen(active) : null },
      phones: s.roster?.map((p) => {
        const online = this.socket(phoneTag(p.id)) !== null;
        // unattended: screen only while its socket is open (absent = unknown); passcode from the Clicker's hello.
        const screen = online ? screenOf(s.phones[p.id]?.state) : undefined;
        return { id: p.id, name: p.name, platform: p.platform, online,
          // On a phone-only hub no Clicker serves the phone, so it is never "active".
          active: clickerHub && p.id === active, lastSeen: phoneLastSeen(p.id), setup: p.setup, attach: p.attach,
          clickerConnected: this.clickerConnected(s, p), ...(screen ? { screen } : {}),
          passcode: clickerHub && (s.bridge.secrets ?? []).includes(p.id), shareLearned: !!p.sharePoint,
          ...(p.platform === "ios" ? { handsAuto: p.handsAuto === true, hands: s.hands[p.id] ?? "unknown" } : {}) };
      }),
      clicker: clickerHub && s.clicker
        ? { id: this.rigId(), name: clickerDisplayName(s.clicker.name, s.bridge.mac), fw, features: clickerFeatures(fw),
          ...(s.bridge.hw ?? s.clicker.hw ? { hw: s.bridge.hw ?? s.clicker.hw } : {}) }
        : null,
      bringUp: this.op?.kind === "bring_up" && this.op.shown ? this.op.info : null,
    });
  }

  /** Sends a UiMessage to every ui socket. */
  protected broadcast(msg: UiMessage): void {
    const text = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets("ui")) {
      try { ws.send(text); } catch { /* closing */ }
    }
  }

  protected broadcastStatus(): void {
    if (this.ctx.getWebSockets("ui").length) this.broadcast({ t: "status", status: this.currentStatus() });
  }

  // ── sockets ──────────────────────────────────────────────────────────────
  override async fetch(req: Request): Promise<Response> {
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("expected websocket", { status: 426 });
    const role = req.headers.get(ROLE_HEADER) as SocketRole | null;
    if (role !== "bridge" && role !== "phone" && role !== "ui") return new Response("bad role", { status: 400 });
    if (role === "bridge" && !this.isClickerHub()) return new Response("no Clicker on this hub", { status: 400 });
    const rigId = req.headers.get(RIG_HEADER);
    if (rigId && this.state().rigId !== rigId) this.update((s) => { s.rigId = rigId; }, false);
    const phoneId = req.headers.get(PHONE_HEADER);
    if (role === "phone" && !phoneId) return new Response("missing phone id", { status: 400 });

    // A phone added since the roster was cached (or a first connection) refreshes it.
    const cached = this.state().roster;
    await this.tryRoster(phoneId !== null && (!cached || !cached.some((p) => p.id === phoneId)));

    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    // The Worker resolved phone → hub just before; if the phone moved in between, tell it to reconnect (it lands on its new hub).
    if (phoneId && role !== "bridge" && !this.state().roster?.some((p) => p.id === phoneId)) {
      server.accept();
      server.close(CLOSE_MOVED, "moved: reconnect");
      return new Response(null, { status: 101, webSocket: client });
    }

    if (role === "ui") {
      this.ctx.acceptWebSocket(server, phoneId ? ["ui", uiTag(phoneId)] : ["ui"]);
      server.send(JSON.stringify({ t: "status", status: this.currentStatus() } satisfies UiMessage));
      return new Response(null, { status: 101, webSocket: client });
    }
    // A new socket replaces only an older socket of the same device: the bridge, or this one phone.
    const tag = phoneId && role === "phone" ? phoneTag(phoneId) : role;
    if (role === "phone" && phoneId) {
      if (this.ctx.getWebSockets(tag).length === 0) this.cameOnline.add(phoneId);
      else this.cameOnline.delete(phoneId);
    }
    for (const old of this.ctx.getWebSockets(tag)) {
      this.socketGone(old, role);
      try { old.close(CLOSE_REPLACED, "replaced by a newer connection"); } catch { /* already closed */ }
    }
    this.ctx.acceptWebSocket(server, role === "phone" ? [role, tag] : [role]);
    if (role === "bridge") this.uiThrottle.reset();
    this.touch(role, role === "phone" ? phoneId : null, true);
    await this.scheduleAlarm();
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Records that the bridge or a phone was just heard from. */
  private touch(role: "bridge" | "phone", phoneId: string | null, notify = false): void {
    const now = Date.now();
    this.update((s) => {
      if (role === "bridge") s.bridge.lastSeen = now;
      else if (phoneId) s.phones[phoneId] = { ...(s.phones[phoneId] ?? { lastSeen: null }), lastSeen: now };
    }, notify);
  }

  private roleOf(ws: WebSocket): SocketRole | null {
    const tag = this.ctx.getTags(ws)[0];
    return tag === "bridge" || tag === "phone" || tag === "ui" ? tag : null;
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const role = this.roleOf(ws);
    if (role === null || role === "ui" || typeof message !== "string") return;
    const phoneId = role === "phone" ? this.phoneIdOf(ws) : null;
    this.touch(role, phoneId);
    let msg: unknown;
    try { msg = JSON.parse(message); } catch { return; }
    if (typeof msg !== "object" || msg === null || !("t" in msg)) return;
    if (role === "bridge") await this.onBridgeMessage(msg);
    else if (phoneId) await this.onPhoneMessage(msg, phoneId);
  }

  private async onBridgeMessage(msg: object): Promise<void> {
    const now = Date.now();
    const ack = DeviceAckSchema.safeParse(msg);
    if (ack.success) {
      this.pending.resolve(ack.data.id, ack.data);
      this.update((s) => { s.bridge.lastSeen = now; }, false);
      return;
    }
    const hello = BridgeHello.safeParse(msg);
    if (hello.success) {
      const h = hello.data;
      await this.tryRoster();
      const s = this.update((st) => {
        st.bridge = { fw: h.fw, mode: h.mode, bleConnected: h.bleConnected, lastSeen: now, mac: h.mac, hw: h.hw,
          activePhone: h.activePhone, peerPhone: h.peerPhone, phones: h.phones, secrets: h.secrets };
      });
      await this.storeHello(s, h);
      if (await this.syncMode()) await this.syncSelection();
      await this.promoteAttached();
      await this.pushUi(true);
      return;
    }
    const evt = BridgeEvent.safeParse(msg);
    if (evt.success) {
      const e = evt.data;
      this.update((s) => {
        s.bridge.lastSeen = now;
        if (e.kind === "ble_connected") {
          s.bridge.bleConnected = true;
          if (e.detail && s.roster?.some((p) => p.id === e.detail)) s.bridge.peerPhone = e.detail;
        }
        if (e.kind === "ble_disconnected") { s.bridge.bleConnected = false; s.bridge.peerPhone = undefined; }
        if (e.kind === "mode_changed") {
          const mode = PointerMode.safeParse(e.detail);
          if (mode.success) s.bridge.mode = mode.data;
        }
      });
      if (e.kind === "phone_claimed" && e.detail) await this.phoneClaimed(e.detail);
      if (e.kind === "ble_connected" || e.kind === "mode_changed") await this.promoteAttached();
    }
  }

  /** Stores the hello's name / fw / hw in the rigs row when they changed (one D1 write per change, not per hello). */
  private async storeHello(s: HubState, h: BridgeHello): Promise<void> {
    const name = nameFromHello(h.name);
    const c = s.clicker;
    if (!c) return;
    const hwJson = h.hw ? JSON.stringify(h.hw) : null;
    if ((name === null || name === c.name) && h.fw === c.fw && (hwJson === null || hwJson === JSON.stringify(c.hw))) return;
    try {
      await setClickerHello(this.env.DB, this.rigId(), { name, fw: h.fw, hw: h.hw ?? null });
      this.update((st) => {
        if (st.clicker) st.clicker = { name: name ?? st.clicker.name, fw: h.fw, hw: h.hw ?? st.clicker.hw };
      }, false);
    } catch (e) {
      console.error(`clicker ${this.rigId()}: could not store its hello`, e);
    }
  }

  protected async onPhoneMessage(msg: object, phoneId: string): Promise<void> {
    const t = (msg as { t?: unknown }).t;
    const id = (msg as { id?: unknown }).id;
    const schema = t === "frame" ? FrameResponse : t === "frame_err" ? FrameError : t === "ack" ? PhoneAck : t === "tree" ? TreeResponse
      : t === "tree_err" ? TreeError : t === "wait" ? WaitResponse : t === "save_image" ? SaveImageResponse : t === "launch" ? LaunchResponse
      : null;
    if (schema) {
      const parsed = schema.safeParse(msg);
      if (parsed.success) this.pending.resolve(parsed.data.id, parsed.data);
      else if (typeof id === "string") this.pending.reject(id, new HubError("internal", `invalid ${t} from phone`));
      return;
    }
    if (t === "state" || t === "wake") {
      // unattended: the screen as the app reports it. A wake answer nobody waits for (keep-awake) still updates it.
      const parsed = t === "state" ? PhoneState.safeParse(msg) : WakeResponse.safeParse(msg);
      if (!parsed.success) return;
      if (parsed.data.t === "wake") this.pending.resolve(parsed.data.id, parsed.data);
      const d = parsed.data;
      this.update((s) => {
        const info = s.phones[phoneId] ?? { lastSeen: Date.now() };
        info.state = screenInfo({ screenOn: d.screenOn, locked: d.locked, ...("secure" in d && d.secure !== undefined ? { secure: d.secure } : {}) },
          Date.now(), info.state);
        s.phones[phoneId] = info;
        // Evidence that the phone opened: the stop after failures starts over.
        if (!d.locked) delete s.unlockFails[phoneId];
      });
      this.signal();
      return;
    }
    const hello = PhoneHello.safeParse(msg);
    if (hello.success) {
      const h = hello.data;
      const cameOnline = this.cameOnline.delete(phoneId);
      this.update((s) => {
        s.phones[phoneId] = { platform: h.platform, screen: h.screen, appVer: h.appVer,
          caps: { events: h.caps.events, saveImage: h.caps.saveImage, launch: h.caps.launch, wake: h.caps.wake }, lastSeen: Date.now() };
        // Came online after being offline: evidence that it opened (an iPhone that started sharing, an Android app that
        // reconnected), for the stop after failures. A phone with caps.wake reports its lock state: only locked:false counts.
        if (cameOnline && !h.caps.wake) delete s.unlockFails[phoneId];
      });
      this.signal();
      await this.adoptPhonePlatform(phoneId, h.platform);
    }
  }

  /** Wakes every waitFor (something a phone said, or a socket went away). */
  private signal(): void {
    for (const f of [...this.signals]) f();
  }

  /** Resolves true once cond() holds (checked now and on every signal), false after ms. */
  private waitFor(cond: () => boolean, ms: number): Promise<boolean> {
    if (cond()) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const done = (v: boolean) => { clearTimeout(timer); this.signals.delete(check); resolve(v); };
      const check = () => { if (cond()) done(true); };
      const timer = setTimeout(() => done(cond()), Math.max(0, ms));
      this.signals.add(check);
    });
  }

  /**
   * A phone's hello is authoritative for its platform (Add phone creates every phone as android): its phones row is
   * corrected, and when it is the Clicker's served phone, rigs.platform too, after which the Clicker is moved to that
   * platform's mode. A D1 failure is logged and retried on the next hello.
   */
  private async adoptPhonePlatform(phoneId: string, platform: Platform): Promise<void> {
    await this.tryRoster();
    const known = this.state().roster?.find((p) => p.id === phoneId);
    if (!known || known.platform === platform) return;
    try {
      await setPhonePlatform(this.env.DB, phoneId, platform);
      this.update((s) => { const p = s.roster?.find((r) => r.id === phoneId); if (p) p.platform = platform; });
    } catch (e) {
      console.error(`hub ${this.rigId()}: could not store platform ${platform} for phone ${phoneId}`, e);
      return;
    }
    if (!this.isClickerHub() || this.activeId(this.state()) !== phoneId) return;
    try {
      await setRigPlatform(this.env.DB, this.rigId(), platform);
    } catch (e) {
      console.error(`clicker ${this.rigId()}: could not store platform ${platform}`, e);
    }
    if (await this.syncMode()) await this.syncSelection();
  }

  // ── phones: which one the Clicker serves ──────────────────────────────────
  /** The mode the Clicker should be in: a hand-set override, else the served phone's platform mode. */
  private async desiredMode(): Promise<PointerMode | null> {
    const s = this.state();
    if (s.modeOverride) return s.modeOverride;
    const platform = await this.platform();
    return platform ? MODE_FOR_PLATFORM[platform] : null;
  }

  /**
   * When the bridge is online and reports a mode other than the one the served phone needs, sends set_mode through the
   * normal command path (the Clicker restarts under that mode's Bluetooth identity). At most once per bridge connection
   * and target mode, so a Clicker that keeps its mode can't make the hub loop; a send that fails (paused, rate limit) is
   * retried on the next hello or resume. Does not wait for the ack. True when the Clicker is already in the right mode
   * (nothing to wait for), false when it is offline, its mode is unknown, or a switch is on its way.
   */
  private async syncMode(): Promise<boolean> {
    const ws = this.socket("bridge");
    const mode = this.state().bridge.mode;
    if (!ws || !mode) return false;
    const want = await this.desiredMode();
    if (!want || want === mode) return true;
    const sent = (ws.deserializeAttachment() ?? {}) as BridgeAttachment;
    if (sent.modeSent === want) return false;
    ws.serializeAttachment({ ...sent, modeSent: want } satisfies BridgeAttachment);
    this.command({ cmd: { op: "set_mode", mode: want } }, "ai", true).catch((e: unknown) => {
      console.warn(`clicker ${this.rigId()}: set_mode ${want} failed`, e);
      try { ws.serializeAttachment({ ...(ws.deserializeAttachment() ?? {}), modeSent: undefined } satisfies BridgeAttachment); } catch { /* socket gone */ }
    });
    return false;
  }

  /**
   * fw ≥ 0.3.0, Clicker in the right mode: keeps the Clicker's own phone filter in line with the server.
   * - It serves the served phone (hello activePhone == activePhoneId), or no filter (null) when no phone is served: a
   *   Clicker left filtering for a phone that was detached, deleted or cleared would drop every other phone's bond.
   * - It forgets bond records of phones that aren't attached any more (`keep`, D-12), so a handset re-added under a new
   *   id isn't held by its old one.
   * Sent at most once per bridge connection and target (phone + roster); a failed send is retried on the next hello,
   * roster reload or resume. Never sent to older firmware, nor before the roster is loaded (keep would wipe it).
   */
  private async syncSelection(): Promise<void> {
    const ws = this.socket("bridge");
    const s = this.state();
    if (!ws || !this.isClickerHub() || !s.roster || !clickerFeatures(this.fw(s)).selectPhone) return;
    const want = s.activePhoneId ?? null;
    const keep = s.roster.map((p) => p.id).slice(0, 16);
    const stale = (s.bridge.phones ?? []).some((id) => !keep.includes(id));
    if ((s.bridge.activePhone ?? null) === want && !stale) return;
    const key = `${want ?? "-"}|${keep.join(",")}`;
    const sent = (ws.deserializeAttachment() ?? {}) as BridgeAttachment;
    if (sent.selectSent === key) return;
    ws.serializeAttachment({ ...sent, selectSent: key } satisfies BridgeAttachment);
    this.command({ cmd: { op: "select_phone", phoneId: want, keep } }, "ai", true).catch((e: unknown) => {
      console.warn(`clicker ${this.rigId()}: select_phone ${want ?? "none"} failed`, e);
      try { ws.serializeAttachment({ ...(ws.deserializeAttachment() ?? {}), selectSent: undefined } satisfies BridgeAttachment); } catch { /* socket gone */ }
    });
  }

  /** The served phone's attach goes pending → attached once the Clicker is connected to it in its mode. */
  private async promoteAttached(): Promise<void> {
    const s = this.state();
    const phone = s.roster?.find((p) => p.id === s.activePhoneId);
    if (!phone || phone.attach !== "pending" || !this.clickerConnected(s, phone)) return;
    await this.markPhoneAttached(phone.id);
  }

  /** BridgeEvent phone_claimed: the Clicker recorded a bond for this phone. */
  private async phoneClaimed(phoneId: string): Promise<void> {
    await this.tryRoster();
    if (this.state().roster?.find((p) => p.id === phoneId)?.attach === "pending") await this.markPhoneAttached(phoneId);
  }

  private async markPhoneAttached(phoneId: string): Promise<void> {
    try {
      await markAttached(this.env.DB, phoneId);
      this.update((st) => { const p = st.roster?.find((r) => r.id === phoneId); if (p) p.attach = "attached"; });
    } catch (e) {
      console.error(`clicker ${this.rigId()}: could not mark phone ${phoneId} attached`, e);
    }
  }

  /** True while a run holds the hub (one that already ended in D1 doesn't; one with no row yet is starting and does). */
  private async runHolds(): Promise<boolean> {
    const held = this.state().activeRunId;
    if (!held) return false;
    const run = await getRun(this.env.DB, held);
    return !run || !isTerminal(run.status);
  }

  /** True while a run holds this hub's Clicker (attach / switch / detach / delete are refused then). */
  async busy(): Promise<boolean> {
    return this.runHolds();
  }

  /**
   * "Use it here": makes `phoneId` the phone the Clicker serves: rigs.active_phone_id and rigs.platform in D1, then the
   * Clicker's mode (android → touch, ios → abs_mouse) via set_mode when the bridge is online in another mode (an offline
   * bridge gets it on its next hello), then (fw ≥ 0.3.0) select_phone once the mode is right.
   * Refused: needs_clicker on a phone-only hub; not_found for a phone not attached here; busy while a run holds the
   * Clicker; bad_request for a phone that never said hello here (its platform is only the default, so the mode could be
   * wrong); and { ok: false, conflict: SAME_KIND_TEXT } to switch between two phones of the same kind on fw < 0.3.0.
   * `attach` (a phone being attached right now) skips the last two: the phone is setting up Bluetooth anyway.
   */
  async useClicker(phoneId: string, opts: { attach?: boolean } = {}): Promise<{ ok: true; status: RigStatus } | { ok: false; conflict: string }> {
    if (!this.isClickerHub()) throw new HubError("needs_clicker", "Attach a Phonepilot Keyboard so the AI can work on this phone.");
    const s = await this.ensureRoster(true);
    const phone = s.roster?.find((p) => p.id === phoneId);
    if (!phone) throw new HubError("not_found", "That phone isn't in your account any more.");
    if (await this.runHolds()) throw new HubError("busy", "A task is using this Phonepilot Keyboard. Stop it or wait for it to finish.");
    const current = s.roster?.find((p) => p.id === s.activePhoneId) ?? null;
    if (!opts.attach && current?.id !== phone.id) {
      if (!s.phones[phone.id]) {
        throw new HubError("bad_request", `${phone.name} hasn't connected yet. Open Phonepilot on it (on an iPhone, start `
          + "sharing the screen), then try again.");
      }
      if (current && current.platform === phone.platform && !clickerFeatures(this.fw(s)).selectPhone) {
        return { ok: false, conflict: SAME_KIND_TEXT };
      }
    }
    if (!(await setActivePhoneRow(this.env.DB, this.rigId(), phone.id, phone.platform))) throw new HubError("not_found", "Phonepilot Keyboard");
    this.update((st) => { st.activePhoneId = phone.id; st.modeOverride = null; });
    if (await this.syncMode()) await this.syncSelection();
    await this.promoteAttached();
    await this.pushUi();
    return { ok: true, status: this.currentStatus() };
  }

  /**
   * A phone left this hub (attached elsewhere, detached, or deleted; D1 already says so): its phone socket and the UI
   * sockets opened for it are closed with `code` (4005 moved: reconnect with the same token/URL; 4004 for a deleted
   * phone), its pending requests fail, and when it was the served phone the Clicker serves none ("not attached").
   */
  async phoneLeft(phoneId: string, code: number = CLOSE_MOVED): Promise<RigStatus> {
    for (const ws of this.ctx.getWebSockets(phoneTag(phoneId))) {
      this.socketGone(ws, "phone");
      try { ws.close(code, code === CLOSE_MOVED ? "moved: reconnect" : "phone removed"); } catch { /* already closed */ }
    }
    for (const ws of this.ctx.getWebSockets(uiTag(phoneId))) {
      try { ws.close(code, code === CLOSE_MOVED ? "moved: reconnect" : "phone removed"); } catch { /* already closed */ }
    }
    if (this.isClickerHub() && this.state().activePhoneId === phoneId) {
      await clearActivePhoneIf(this.env.DB, this.rigId(), phoneId);
    }
    this.update((st) => {
      delete st.phones[phoneId];
      if (st.activePhoneId === phoneId) st.activePhoneId = null;
      // Its hands are another hub's business now (that hub starts at unknown).
      delete st.hands[phoneId];
      delete st.handsOffAt[phoneId];
      delete st.handsRun[phoneId];
      delete st.personAt[phoneId];
    }, false);
    await this.ensureRoster(true);
    this.broadcastStatus();
    await this.pushUi();
    return this.currentStatus();
  }

  /** True once a Clicker has ever connected to this hub (a bridge socket was accepted: bridge.lastSeen is set then). */
  private boardEverConnected(): boolean {
    return this.state().bridge.lastSeen !== null || this.ctx.getWebSockets("bridge").length > 0;
  }

  /**
   * Legacy DELETE /api/rigs/:rigId/phones/:phoneId: removes one of the Clicker's phones, never the served phone, never
   * the last one. Deletes its phones (and legacy rig_phones) row, closes its sockets (CLOSE_REMOVED) and pushes the new status. `conflict`
   * carries the reason for a 409; not_found for a phone of another Clicker.
   */
  async removePhone(phoneId: string): Promise<{ ok: true } | { ok: false; conflict: string }> {
    const s = await this.ensureRoster(true);
    const phone = s.roster?.find((p) => p.id === phoneId);
    if (!phone) throw new HubError("not_found", "That phone isn't in your account any more.");
    if (phone.id === this.activeId(s)) {
      return { ok: false, conflict: `${phone.name} has the Phonepilot Keyboard. Tap Use it here on another phone first, then remove this one.` };
    }
    if ((s.roster?.length ?? 0) <= 1) return { ok: false, conflict: `${phone.name} is the only phone on this Phonepilot Keyboard.` };
    // Its legacy rig_phones row goes too (as in db.deletePhoneRow), so a rollback to the previous Worker can't bring its token back.
    await this.env.DB.batch([
      this.env.DB.prepare("DELETE FROM phones WHERE id = ? AND clicker_id = ?").bind(phone.id, this.rigId()),
      this.env.DB.prepare("DELETE FROM rig_phones WHERE id = ? AND rig_id = ?").bind(phone.id, this.rigId()),
    ]);
    await this.phoneLeft(phone.id, CLOSE_REMOVED);
    return { ok: true };
  }

  /**
   * Wipes this hub, only while no Clicker has ever connected: closes every socket (CLOSE_REMOVED), rejects what is
   * pending, and deletes all storage and the alarm. False (nothing changed) once a Clicker has connected. The caller
   * deletes the D1 rows. Also used for a deleted phone's own hub ("phone:<id>"), which never has a Clicker.
   */
  async forget(): Promise<boolean> {
    if (this.boardEverConnected()) return false;
    for (const ws of this.ctx.getWebSockets()) {
      const role = this.roleOf(ws);
      if (role && role !== "ui") this.socketGone(ws, role);
      try { ws.close(CLOSE_REMOVED, "removed"); } catch { /* already closed */ }
    }
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.approvals = this.createSchema();
    return true;
  }

  /** The hub's phones changed in D1 (added, attached here, renamed, setup progress): reload them and push the new status. */
  async phonesChanged(): Promise<RigStatus> {
    await this.ensureRoster(true);
    this.broadcastStatus();
    await this.pushUi();
    return this.currentStatus();
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const role = this.roleOf(ws);
    if (role && role !== "ui") this.socketGone(ws, role);
    try { ws.close(code, reason); } catch { /* already closed */ }
    this.broadcastStatus();
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    const role = this.roleOf(ws);
    if (role && role !== "ui") this.socketGone(ws, role);
    this.broadcastStatus();
  }

  /** Treats a socket as dead: rejects its pending requests, closes it and pushes the offline status. */
  private dropSocket(ws: WebSocket, role: "bridge" | "phone", code: number, reason: string): void {
    this.socketGone(ws, role);
    try { ws.close(code, reason); } catch { /* already closed */ }
    this.broadcastStatus();
  }

  private idleMs(role: "bridge" | "phone"): number {
    return role === "bridge" ? this.bridgeIdleMs : this.phoneIdleMs;
  }

  /** Each open bridge / phone socket with the time it goes stale unless it sends something. */
  private idleDeadlines(): { ws: WebSocket; role: "bridge" | "phone"; deadline: number }[] {
    const s = this.state();
    const out: { ws: WebSocket; role: "bridge" | "phone"; deadline: number }[] = [];
    const bridge = this.socket("bridge");
    if (bridge) out.push({ ws: bridge, role: "bridge", deadline: (this.lastSeen("bridge", s.bridge.lastSeen) ?? Date.now()) + this.idleMs("bridge") });
    for (const ws of this.ctx.getWebSockets("phone")) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      const id = this.phoneIdOf(ws);
      const seen = id ? this.lastSeen(phoneTag(id), s.phones[id]?.lastSeen ?? null) : null;
      out.push({ ws, role: "phone", deadline: (seen ?? Date.now()) + this.idleMs("phone") });
    }
    return out;
  }

  /** Closes every bridge / phone socket that has sent nothing (auto-answered pings included) for its idle limit. */
  private reapIdle(now = Date.now()): void {
    for (const { ws, role, deadline } of this.idleDeadlines()) {
      if (now >= deadline) this.dropSocket(ws, role, CLOSE_IDLE, `${role} idle`);
    }
  }

  private socketGone(ws: WebSocket, role: "bridge" | "phone"): void {
    const code = role === "bridge" ? "bridge_offline" : "phone_offline";
    this.pending.rejectSocket(ws, () => new HubError(code, role === "phone" ? "The phone isn't connected. Open Phonepilot on it." : "The Phonepilot Keyboard is offline. Check that it is plugged in and on Wi-Fi."));
    if (role === "phone") {
      // Its screen state goes with it: an offline phone's screen is unknown.
      const id = this.phoneIdOf(ws);
      if (id && this.state().phones[id]?.state) this.update((s) => { if (s.phones[id]) delete s.phones[id].state; }, false);
      if (id) this.keptAwakeAt.delete(id);
    }
    this.signal();
  }

  // ── the Clicker's screen (ui, fw ≥ 0.3.0) ─────────────────────────────────
  /**
   * Pushes what only the hub knows (served phone's name, run state, task, step) to the Clicker: throttled to ≤ 2/s with
   * the latest state winning; `force` resends an unchanged state (a Clicker that just said hello). Never sent to firmware
   * older than 0.3.0, never blocks or fails anything: the ack is awaited in the background and only logged.
   */
  private async pushUi(force = false): Promise<void> {
    if (!this.isClickerHub() || !this.socket("bridge")) return;
    const s = this.state();
    if (!clickerFeatures(this.fw(s)).ui) return;
    const phone = s.roster?.find((p) => p.id === s.activePhoneId) ?? null;
    const r = this.uiThrottle.offer(uiCommand(phone?.name ?? null, s.ui, phone?.id ?? null), Date.now(), force);
    if (r.send) this.sendUi(r.send);
    if (r.waitMs !== null) this.scheduleUiFlush(r.waitMs);
  }

  private scheduleUiFlush(ms: number): void {
    if (this.uiTimer) return;
    this.uiTimer = setTimeout(() => {
      this.uiTimer = null;
      const r = this.uiThrottle.flush(Date.now());
      if (r.send) this.sendUi(r.send);
      if (r.waitMs !== null) this.scheduleUiFlush(r.waitMs);
    }, ms);
  }

  private sendUi(cmd: UiCommand): void {
    const ws = this.socket("bridge");
    if (!ws || !clickerFeatures(this.fw()).ui) return;
    const env = CmdEnvelope.parse({ t: "cmd", id: ulid(), cmd });
    this.pending.wait<DeviceAck>(env.id, ws, this.ackBaseMs, "timeout", "no ack for ui")
      .then((ack) => { if (!ack.ok) console.warn(`clicker ${this.rigId()}: ui refused (${ack.err ?? "?"})`); })
      .catch((e: unknown) => console.warn(`clicker ${this.rigId()}: ui not acked`, e instanceof Error ? e.message : e));
    try {
      ws.send(JSON.stringify(env));
      console.log(`clicker ${this.rigId()}: ui ${JSON.stringify(cmd)}`);
    } catch (e) {
      this.pending.reject(env.id, new HubError("bridge_offline", "The Phonepilot Keyboard went offline. Check that it is plugged in and on Wi-Fi."));
      console.warn(`clicker ${this.rigId()}: ui not sent`, e);
    }
  }

  /** A run event moves the screen state (working / step / done / failed); a new run's task text comes from D1. */
  private async uiRunEvent(runId: string, ev: RunEvent): Promise<void> {
    if (!this.isClickerHub()) return;
    const prev = this.state().ui;
    const next = nextUiRun(prev, runId, ev);
    if (prev.runId !== runId) {
      try { next.task = await runTaskText(this.env.DB, runId); } catch { next.task = null; }
    }
    this.update((s) => { s.ui = next; }, false);
    await this.pushUi();
  }

  // ── commands ─────────────────────────────────────────────────────────────
  /** Runs `task` after everything queued before it (commands, frames and clipboard share one queue). */
  protected enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** One rate budget per source (the AI and the person can't starve each other); the hub's own commands take none. */
  private takeRateSlot(source: CommandSource): void {
    if (source === "hub") return;
    const now = Date.now();
    const recent = (source === "person" ? this.personSends : this.recentSends).filter((t) => now - t < 1000);
    if (source === "person") this.personSends = recent;
    else this.recentSends = recent;
    if (recent.length >= (source === "person" ? PERSON_RATE_LIMIT : RATE_LIMIT)) {
      throw new HubError("busy", "Too many actions at once. Wait a moment, then try again.");
    }
    recent.push(now);
  }

  /** Runs `task` when every Clicker command before it has been acked (one command on the Clicker at a time). */
  private withClicker<T>(task: () => Promise<T>): Promise<T> {
    const run = this.clickerChain.then(task, task);
    this.clickerChain = run.catch(() => undefined);
    return run;
  }

  /** The AI's (or a routine's) command: refused while paused, in order with its frames, trees and waits. */
  async sendCommand(input: unknown): Promise<DeviceAck> {
    return this.command(input, "ai");
  }

  /**
   * The person's own command (remote control on the website, the phone's test tap). Not refused while paused (Stop stops
   * the AI, not the owner); its own rate budget; it does not wait behind the AI's frames or phone-side waits, only behind
   * the Clicker command in flight. While a task holds the hub it is recorded in it (RunEvent user_action) and the AI is
   * told on its next request (USER_ACTIONS_HEADER). A runId in the input is ignored. On an iPhone it may turn hands on
   * first (handsForPerson); `testTap` (POST /app/test-tap: the app saw AssistiveTouch on) never does.
   */
  async personCommand(input: unknown, opts: { testTap?: boolean } = {}): Promise<DeviceAck> {
    const parsed = CommandInput.safeParse(input);
    if (!parsed.success) throw new HubError("bad_request", parsed.error.issues.map((i) => i.message).join("; "));
    const { cmd } = parsed.data;
    const active = this.activeId(this.state());
    // Remote control on an iPhone: its first pointer command turns hands on first (see handsForPerson).
    if (active && !opts.testTap) {
      const ack = await this.handsForPerson(active, cmd);
      if (ack) return ack;
    }
    // On a phone that says its lock screen is up, a tap, key or text may be the PIN itself (PIN-pad taps give the code
    // away by position): it is sent, but not recorded, not pushed to viewers and not told to the AI. An iPhone reports
    // no lock state, so there this can't be told apart.
    // A pattern lock is drawn with a swipe; a long press can be part of a PIN too.
    const onLockScreen = active !== null && this.phoneWs(active) !== null && this.state().phones[active]?.state?.locked === true
      && (cmd.op === "tap" || cmd.op === "type" || cmd.op === "key" || cmd.op === "swipe" || cmd.op === "long_press");
    const ack = await this.command({ cmd }, "person");
    const runId = this.state().activeRunId;
    if (active) {
      this.keepAwakeOn(active);
      this.keepAwake(active);
    }
    if (onLockScreen) return ack;
    if (runId && (await this.runHolds().catch(() => false))) {
      this.update((s) => { s.userActions[runId] = pushUserAction(s.userActions[runId], userAction(cmd, ack.ok, Date.now())); }, false);
      await this.appendRunEvent(runId, { type: "user_action", cmd, ok: ack.ok })
        .catch((e: unknown) => console.warn(`hub ${this.rigId()}: user_action not recorded`, e));
    }
    return ack;
  }

  /**
   * What the person did during `runId` since the last call (USER_ACTIONS_HEADER), and forgets it; null when nothing.
   * Called by the /internal/rigs/:rigId/* routes for every request that carried runId.
   */
  async takeUserActions(runId: string): Promise<UserActions | null> {
    const list = this.state().userActions[runId];
    if (!list?.length) return null;
    this.update((s) => { delete s.userActions[runId]; }, false);
    return { actions: list };
  }

  /**
   * `source` "hub": the hub's own commands (set_mode / select_phone sync, bring-up keys, the unlock code); these may send
   * set_secret / type_secret. Generic routes never reach that source. `sync`: the hub's set_mode / select_phone, sent
   * like the AI's (refused while paused, retried on resume) but not a hand-set mode override.
   */
  private async command(input: unknown, source: CommandSource, sync = false): Promise<DeviceAck> {
    const parsed = CommandInput.safeParse(input);
    if (!parsed.success) throw new HubError("bad_request", parsed.error.issues.map((i) => i.message).join("; "));
    const { cmd, runId } = parsed.data;
    if (source !== "hub" && isSecretCommand(cmd)) throw new HubError("bad_request", TEXT.secretAsCommand);
    if (source === "ai" && this.state().paused) throw new HubError("paused", TEXT.aiStopped);
    // The person's input never lands in the middle of a bring-up or an unlock (the AI's waits for it, below).
    if (source === "person" && this.op) throw new HubError("busy", DeviceHub.busyText(this.op));
    if (!this.isClickerHub()) throw new HubError("bridge_offline", "Attach a Phonepilot Keyboard so the AI can work on this phone.");
    const fwNeeded = cmd.op === "select_phone" || cmd.op === "ui" || cmd.op === "set_hw";
    if (fwNeeded && !clickerFeatures(this.fw()).selectPhone) {
      throw new HubError("unsupported_on_platform", "Update the Phonepilot Keyboard to use this.");
    }
    const unlockNeeded = isSecretCommand(cmd) || (cmd.op === "consumer" && cmd.usage === "POWER");
    if (unlockNeeded && !fwAtLeast(this.fw(), UNLOCK_FW)) throw new HubError("unsupported_on_platform", TEXT.updateForUnlock);
    this.takeRateSlot(source);
    if (source !== "ai") return this.withClicker(() => this.sendToClicker(cmd, undefined, source, false));
    if (runId) await this.prepareForTask(runId, false);
    return this.enqueue(async () => {
      // A bring-up or unlock in progress keeps the Clicker to itself (bounded by its deadline). The check and the place in
      // the Clicker chain are taken in one go, so no command of the AI's can slip between its prompt keys and the code.
      await this.opsSettled();
      return this.withClicker(async () => {
        if (this.state().paused) throw new HubError("paused", TEXT.aiStopped);
        return this.sendToClicker(cmd, runId, source, sync);
      });
    });
  }

  /** Sends one command and waits for its ack (no ack in time drops the Clicker socket as half-open). */
  private async sendToClicker(cmd: DeviceCommand, runId: string | undefined, source: CommandSource, sync: boolean): Promise<DeviceAck> {
    const internal = source === "hub" || sync;
    const ws = this.socket("bridge");
    if (!ws) throw new HubError("bridge_offline", "The Phonepilot Keyboard is offline. Check that it is plugged in and on Wi-Fi, then try again.");
    const env = CmdEnvelope.parse({ t: "cmd", id: ulid(), cmd });
    const reply = this.pending.wait<DeviceAck>(env.id, ws, ackTimeoutMs(env.cmd, this.ackBaseMs), "timeout", `no ack for ${env.cmd.op}`,
      () => this.dropSocket(ws, "bridge", CLOSE_NO_REPLY, "ack timeout"));
    ws.send(JSON.stringify(env));
    const ack = await reply;
    const sent = env.cmd;
    if (sent.op === "set_mode" && ack.ok) {
      // The Clicker restarts and its next hello confirms; until then status shows the mode it accepted.
      this.update((s) => { s.bridge.mode = sent.mode; if (!internal) s.modeOverride = sent.mode; });
    }
    if (sent.op === "select_phone" && ack.ok) {
      // It drops other connections; which phone reconnects is known again from its next event or hello.
      this.update((s) => {
        s.bridge.activePhone = sent.phoneId;
        s.bridge.peerPhone = undefined;
        if (sent.keep && s.bridge.phones) s.bridge.phones = s.bridge.phones.filter((id) => sent.keep!.includes(id));
      });
    }
    // Never recorded for the unlock code: only the AI's own commands (with a runId) become "command" events.
    if (runId && source === "ai") await this.appendRunEvent(runId, { type: "command", cmd: env.cmd, ack });
    return ack;
  }

  /** Closes the bridge socket after its token was rotated; its in-flight commands reject bridge_offline. */
  async dropBridge(): Promise<void> {
    for (const ws of this.ctx.getWebSockets("bridge")) {
      this.socketGone(ws, "bridge");
      try { ws.close(CLOSE_TOKEN_ROTATED, "bridge token rotated"); } catch { /* already closed */ }
    }
    this.broadcastStatus();
  }

  /** Kill switch: pauses the rig and sends release_all immediately (not queued behind other commands). */
  async stop(): Promise<RigStatus> {
    this.update((s) => { s.paused = true; });
    // A bring-up or unlock in flight ends at its next step (paused), and its waits wake up now.
    const op = this.op;
    if (op && !op.abort) {
      op.abort = new HubError("paused", op.kind === "unlock" ? TEXT.unlockStopped(op.phoneName) : op.kind === "hands"
        ? TEXT.handsStopped(op.phoneName) : TEXT.bringUpStopped(op.phoneName));
      this.signal();
    }
    const ws = this.socket("bridge");
    if (ws) {
      const env = CmdEnvelope.parse({ t: "cmd", id: ulid(), cmd: { op: "release_all" } });
      this.pending.wait(env.id, ws, this.ackBaseMs, "timeout", "release_all",
        () => this.dropSocket(ws, "bridge", CLOSE_NO_REPLY, "ack timeout")).catch(() => undefined);
      ws.send(JSON.stringify(env));
    }
    return this.currentStatus();
  }

  async resume(): Promise<RigStatus> {
    this.update((s) => { s.paused = false; });
    if (await this.syncMode()) await this.syncSelection(); // a switch made while paused couldn't send set_mode / select_phone
    return this.currentStatus();
  }

  async status(): Promise<RigStatus> {
    await this.tryRoster();
    this.reapIdle();
    return this.currentStatus();
  }

  async setActiveRun(runId: string | null): Promise<void> {
    this.update((s) => { s.activeRunId = runId; });
  }

  /**
   * Makes `runId` the active run. False when another run is active. A held run that has already ended in D1 (its
   * runner went away, or a release was lost) does not block the rig; one with no row yet is still starting and does.
   */
  async claimRun(runId: string): Promise<boolean> {
    const held = this.state().activeRunId;
    if (held && held !== runId) {
      const run = await getRun(this.env.DB, held);
      if (!run || !isTerminal(run.status)) return false;
      // The D1 read let other calls in: only take over if nobody changed the active run meanwhile.
      if (this.state().activeRunId !== held) return false;
      console.warn(`rig ${this.rigId()}: run ${held} ended (${run.status}) without freeing the rig; ${runId} takes over`);
    }
    // New work on the served phone: a pending hands off is dropped (its first request turns hands on if needed).
    this.update((st) => {
      st.activeRunId = runId;
      if (st.activePhoneId) delete st.handsOffAt[st.activePhoneId];
    });
    return true;
  }

  /** Clears the active run only if it is still `runId`; the served iPhone's hands go off HANDS_OFF_GRACE_MS later. */
  async releaseRun(runId: string): Promise<void> {
    if (this.state().activeRunId !== runId) return;
    this.update((s) => { s.activeRunId = null; });
    const phoneId = this.state().activePhoneId;
    if (phoneId) await this.scheduleHandsOff(phoneId, Date.now() + this.handsGraceMs);
  }

  // ── frames and clipboard ─────────────────────────────────────────────────
  /**
   * Asks the phone (`phoneId`, default the active phone) for a fresh frame once everything queued before it has been acked, stores the JPEG in R2 and
   * returns it. Rejects phone_offline (no phone, not broadcasting, or no frame within frameBaseMs + settleMs).
   */
  async getFrame(input: (Partial<FrameOptions> & { runId?: string; phoneId?: string }) | undefined = {}): Promise<Frame> {
    const { runId, phoneId, ...rest } = input ?? {};
    const parsed = FrameOptions.safeParse(rest);
    if (!parsed.success) throw new HubError("bad_request", parsed.error.issues.map((i) => i.message).join("; "));
    const opts = parsed.data;
    if (runId) await this.prepareForTask(runId);
    return this.enqueue(async () => {
      const ws = (await this.activePhoneSocket(phoneId))?.ws;
      if (!ws) throw new HubError("phone_offline", "The phone isn't connected. Open Phonepilot on it.");
      const req = FrameRequest.parse({ ...opts, t: "frame_req", id: ulid() });
      const reply = this.pending.wait<FrameResponse | FrameError>(req.id, ws, this.frameBaseMs + opts.settleMs, "phone_offline",
        `no frame within ${this.frameBaseMs + opts.settleMs} ms`, () => this.dropSocket(ws, "phone", CLOSE_NO_REPLY, "frame timeout"));
      ws.send(JSON.stringify(req));
      const msg = await reply;
      if (msg.t === "frame_err") {
        throw msg.err === "not_broadcasting" ? new HubError("phone_offline", "The phone isn't sharing its screen. Open Phonepilot and tap Show screen to the AI.") : new HubError("internal", `frame_err ${msg.err}`);
      }
      const frame = await storeFrame(this.env.FRAMES, this.rigId(), msg);
      if (runId) await this.appendRunEvent(runId, { type: "frame", frameKey: frame.frameKey, w: frame.w, h: frame.h });
      return frame;
    });
  }

  /** Android only: sets the phone's clipboard (in command order). */
  async setClipboard(text: string): Promise<void> {
    const parsed = ClipboardRequest.safeParse({ text });
    if (!parsed.success) throw new HubError("bad_request", "That text is too long. Keep it under 4000 characters.");
    if ((await this.platform()) === "ios") throw new HubError("unsupported_on_platform", "Only Android phones can do this.");
    return this.enqueue(async () => {
      const ws = (await this.activePhoneSocket())?.ws;
      if (!ws) throw new HubError("phone_offline", "The phone isn't connected. Open Phonepilot on it.");
      const msg = ClipboardSet.parse({ t: "clipboard_set", id: ulid(), text: parsed.data.text });
      const reply = this.pending.wait<PhoneAck>(msg.id, ws, this.frameBaseMs, "timeout", "no clipboard ack");
      ws.send(JSON.stringify(msg));
      const ack = await reply;
      if (!ack.ok) throw new HubError("internal", "The phone couldn't paste that. Try again.");
    });
  }

  // ── tree, phone-side waits and gallery screenshots (no image reaches the hub) ──
  /** The active phone's open socket, or phone_offline; unsupported_on_platform when it lacks `cap` (iOS, older apps). */
  private async phoneWith(cap: keyof PhoneCaps, why: string): Promise<WebSocket> {
    const phone = await this.activePhoneSocket();
    if (!phone) throw new HubError("phone_offline", "The phone isn't connected. Open Phonepilot on it.");
    if (!phone.info?.caps?.[cap]) throw new HubError("unsupported_on_platform", why);
    return phone.ws;
  }

  private static treeFailure(err: TreeError["err"]): HubError {
    return err === "no_tree" ? new HubError("unsupported_on_platform", "Phonepilot can't see this screen. Turn on Let the AI see the screen in Phonepilot.")
      : new HubError("internal", `tree_err ${err}`);
  }

  private static snapshot(msg: TreeSnapshot): TreeSnapshot {
    const out: TreeSnapshot = { ts: msg.ts, w: msg.w, h: msg.h, a11y: msg.a11y, settled: msg.settled };
    if (msg.fg !== undefined) out.fg = msg.fg;
    return out;
  }

  /**
   * The accessibility tree only (phones with caps.events), once everything queued before it has been acked, so it
   * reflects the last action. Nothing is stored and no run event is appended (the agent reports its own actions).
   * Rejects phone_offline (no phone), unsupported_on_platform (no event source, or the accessibility service is off),
   * timeout (no reply within maxSettleMs + frameBaseMs).
   */
  async getTree(input: (Partial<TreeOptions> & { runId?: string }) | undefined = {}): Promise<TreeSnapshot> {
    const { runId, ...rest } = input ?? {};
    const parsed = TreeOptions.safeParse(rest);
    if (!parsed.success) throw new HubError("bad_request", parsed.error.issues.map((i) => i.message).join("; "));
    const opts = parsed.data;
    if (runId) await this.prepareForTask(runId);
    return this.enqueue(async () => {
      const ws = await this.phoneWith("events", "this phone app can't send its layout without a screenshot");
      const req = TreeRequest.parse({ ...opts, t: "tree_req", id: ulid() });
      const ms = opts.maxSettleMs + this.frameBaseMs;
      const reply = this.pending.wait<TreeResponse | TreeError>(req.id, ws, ms, "timeout", `no tree within ${ms} ms`);
      ws.send(JSON.stringify(req));
      const msg = await reply;
      if (msg.t === "tree_err") throw DeviceHub.treeFailure(msg.err);
      return DeviceHub.snapshot(msg);
    });
  }

  /**
   * Waits on the phone until `text` appears (or, with absent, disappears) in the tree; hit:false when timeoutMs ran out.
   * Queued like getTree, so it starts after the previous command's ack and holds later commands until it answers.
   * Same errors as getTree; a phone that disconnects mid-wait rejects phone_offline.
   */
  async waitText(input: unknown): Promise<WaitTextResult> {
    const { runId, ...rest } = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
    const parsed = WaitOptions.safeParse(rest);
    if (!parsed.success) throw new HubError("bad_request", parsed.error.issues.map((i) => `${i.path.map(String).join(".")}: ${i.message}`).join("; "));
    const opts = parsed.data;
    if (typeof runId === "string") await this.prepareForTask(runId);
    return this.enqueue(async () => {
      const ws = await this.phoneWith("events", "this phone app can't wait for text on the phone");
      const req = WaitRequest.parse({ ...opts, t: "wait_req", id: ulid() });
      const ms = opts.timeoutMs + opts.maxSettleMs + this.frameBaseMs;
      const reply = this.pending.wait<WaitResponse | TreeError>(req.id, ws, ms, "timeout", `no wait reply within ${ms} ms`);
      ws.send(JSON.stringify(req));
      const msg = await reply;
      if (msg.t === "tree_err") throw DeviceHub.treeFailure(msg.err);
      return { hit: msg.hit, tree: DeviceHub.snapshot(msg.tree) };
    });
  }

  /**
   * Saves the current screen to the phone's gallery (in command order); resolves with the file name. Rejects
   * unsupported_on_platform without caps.saveImage, phone_offline when there is no phone or screen capture is off,
   * timeout after saveImageMs.
   */
  async saveScreenshot(input: { runId?: string } | undefined = {}): Promise<{ name: string }> {
    if (input?.runId) await this.prepareForTask(input.runId);
    return this.enqueue(async () => {
      const ws = await this.phoneWith("saveImage", "this phone app can't save screenshots to its gallery");
      const req = SaveImageRequest.parse({ t: "save_image_req", id: ulid() });
      const reply = this.pending.wait<SaveImageResponse>(req.id, ws, this.saveImageMs, "timeout", `no save_image reply within ${this.saveImageMs} ms`);
      ws.send(JSON.stringify(req));
      const msg = await reply;
      if (!msg.ok) {
        throw msg.err === "not_broadcasting" ? new HubError("phone_offline", "The phone isn't sharing its screen. Open Phonepilot and tap Show screen to the AI.")
          : new HubError("internal", `save_image failed${msg.err ? `: ${msg.err}` : ""}`);
      }
      return { name: msg.name ?? "screenshot" };
    });
  }

  /**
   * Opens an app on the phone by launcher label or package name (caps.launch), in command order. Rejects
   * unsupported_on_platform without caps.launch, phone_offline without a phone, not_found when no app matches,
   * bad_request when several match equally well (the detail lists them as "Label (pkg)"), timeout after launchMs.
   */
  async launchApp(input: unknown): Promise<{ pkg: string; label: string }> {
    const { runId, ...rest } = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
    const parsed = LaunchRequest.pick({ name: true }).safeParse(rest);
    if (!parsed.success) throw new HubError("bad_request", parsed.error.issues.map((i) => `${i.path.map(String).join(".")}: ${i.message}`).join("; "));
    const { name } = parsed.data;
    if (typeof runId === "string") await this.prepareForTask(runId);
    return this.enqueue(async () => {
      const ws = await this.phoneWith("launch", "this phone app can't open apps by name; open it from the home screen instead");
      const req = LaunchRequest.parse({ t: "launch_req", id: ulid(), name });
      const reply = this.pending.wait<LaunchResponse>(req.id, ws, this.launchMs, "timeout", `no launch reply within ${this.launchMs} ms`);
      ws.send(JSON.stringify(req));
      const msg = await reply;
      if (msg.ok) return { pkg: msg.pkg ?? name, label: msg.label ?? msg.pkg ?? name };
      if (msg.err === "not_found") throw new HubError("not_found", `There is no app called ${name} on the phone.`);
      if (msg.err === "ambiguous") {
        const list = (msg.candidates ?? []).map((c) => `${c.label} (${c.pkg})`).join(", ");
        throw new HubError("bad_request", `Several apps match ${name}${list ? `: ${list}` : ""}. Use the full name.`);
      }
      throw new HubError("internal", `launch failed${msg.err ? `: ${msg.err}` : ""}`);
    });
  }

  // ── unattended: live frames, keep-awake, unlock code, bring-up, learn-share ──
  /** Sleeps `ms` × sequenceScale (key sequence pauses and the waits between bring-up steps that aren't event-driven). */
  private pause(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms * this.sequenceScale));
  }

  private phoneWs(phoneId: string): WebSocket | null {
    return this.socket(phoneTag(phoneId));
  }

  /**
   * A small, fast frame for remote control (POST /api/phones/:phoneId/live-frame): no OCR, no layout, no settle; nothing
   * is stored (no R2 object, no run event, no D1 write). It is sent outside the command queue (the phone apps answer
   * frame_req by id, independently of tree reads and waits), so it never waits behind the AI's phone-side wait. At most
   * one is on its way per phone; callers in the meantime get the same frame. A slow phone fails only this request
   * (timeout after liveFrameMs); its socket stays open and the AI's own request in flight carries on. phoneId: any phone
   * of this hub (default: the served one).
   */
  async liveFrame(input: { phoneId?: string; maxSide?: number; quality?: number } | undefined = {}): Promise<LiveFrame> {
    const { phoneId: wanted, ...rest } = input ?? {};
    const parsed = LiveFrameRequest.safeParse(rest);
    if (!parsed.success) throw new HubError("bad_request", parsed.error.issues.map((i) => `${i.path.map(String).join(".")}: ${i.message}`).join("; "));
    const s = await this.ensureRoster().catch(() => this.state());
    const phoneId = wanted ? (s.roster?.some((p) => p.id === wanted) ? wanted : null) : this.activeId(s);
    if (!phoneId) throw new HubError("phone_offline", TEXT.phoneOffline);
    const inFlight = this.liveInFlight.get(phoneId);
    if (inFlight) return inFlight;
    const p = this.askLiveFrame(phoneId, parsed.data).finally(() => this.liveInFlight.delete(phoneId));
    this.liveInFlight.set(phoneId, p);
    return p;
  }

  private async askLiveFrame(phoneId: string, opts: LiveFrameRequest): Promise<LiveFrame> {
    const ws = this.phoneWs(phoneId);
    if (!ws) throw new HubError("phone_offline", TEXT.phoneOffline);
    this.keepAwake(phoneId);
    const msg = await this.askFrame(ws, { maxSide: opts.maxSide, quality: opts.quality, ocr: false, a11y: false, settleMs: 0, quietMs: 0 },
      this.liveFrameMs, TEXT.liveTimeout);
    const jpeg = decodeBase64(msg.jpegB64);
    if (jpeg.byteLength > MAX_JPEG_BYTES) throw new HubError("internal", `frame is ${jpeg.byteLength} bytes (max ${MAX_JPEG_BYTES})`);
    return { jpeg, w: msg.w, h: msg.h, ts: msg.ts };
  }

  /** frame_req outside the queue; a timeout fails only this request (`timeout`), the socket stays open. Nothing is stored. */
  private async askFrame(ws: WebSocket, opts: Partial<FrameOptions>, ms: number, timeoutText: string): Promise<FrameResponse> {
    const req = FrameRequest.parse({ ...opts, t: "frame_req", id: ulid() });
    const reply = this.pending.wait<FrameResponse | FrameError>(req.id, ws, ms, "timeout", timeoutText);
    ws.send(JSON.stringify(req));
    const msg = await reply;
    if (msg.t === "frame_err") {
      throw msg.err === "not_broadcasting" ? new HubError("phone_offline", TEXT.notSharing) : new HubError("internal", `frame_err ${msg.err}`);
    }
    return msg;
  }

  /**
   * Keep-awake: while a phone with caps.wake is being used (a live frame, a command for it, a task on it), wake_req with
   * wake:false and keepAwakeS at most once per KEEP_AWAKE.everyMs, without waiting for the answer. wake:false only moves
   * the deadline: it never turns a dark screen on nor brings up the unlock prompt. Not sent to a phone that reports itself
   * locked or dark (watching a lock screen must not keep it lit), nor after the owner locked it (keepAwakeOff).
   */
  private keepAwake(phoneId: string): void {
    const s = this.state();
    const info = s.phones[phoneId];
    if (!info?.caps?.wake || s.keepAwakeOff[phoneId]) return;
    if (info.state && (!info.state.screenOn || info.state.locked)) return;
    const ws = this.phoneWs(phoneId);
    if (!ws) return;
    const now = Date.now();
    const last = this.keptAwakeAt.get(phoneId);
    if (last !== undefined && now - last < KEEP_AWAKE.everyMs) return;
    this.keptAwakeAt.set(phoneId, now);
    try {
      ws.send(JSON.stringify(WakeRequest.parse({ t: "wake_req", id: ulid(), keepAwakeS: KEEP_AWAKE.keepAwakeS, wake: false })));
    } catch { /* closing */ }
  }

  /** The owner (or a new task) acts on the phone again: keep-awake may be sent again. */
  private keepAwakeOn(phoneId: string): void {
    if (this.state().keepAwakeOff[phoneId]) this.update((s) => { delete s.keepAwakeOff[phoneId]; }, false);
  }

  /** A real wake (wake:true: screen on, unlock prompt when locked); the phone's answer, or null when none came within ms. */
  private async wakeReq(phoneId: string, ms: number): Promise<WakeAnswer | null> {
    const ws = this.phoneWs(phoneId);
    if (!ws) return null;
    const req = WakeRequest.parse({ t: "wake_req", id: ulid(), keepAwakeS: KEEP_AWAKE.keepAwakeS, wake: true });
    this.keptAwakeAt.set(phoneId, Date.now());
    const reply = this.pending.wait<WakeResponse>(req.id, ws, ms, "timeout", "no wake answer");
    try {
      ws.send(JSON.stringify(req));
      const a = await reply;
      return { ok: a.ok, screenOn: a.screenOn, locked: a.locked };
    } catch {
      return null;
    }
  }

  /**
   * Before a request of a task or routine (it carries a runId): when the served phone is offline, or reports its screen
   * off or locked, run a bring-up first (at most once per phone per autoCooldownMs, and only when the Clicker can reach
   * the phone now); a bring-up that fails answers the request with its error. Then keep the phone awake.
   * A bring-up or unlock already running (the website's) is waited for, at most until its deadline.
   * `needsSocket` false (a Clicker command): the command itself doesn't need the phone's socket, so only a phone that
   * says its screen is off or locked triggers it; an offline phone gets its command as before (the AI's next frame,
   * tree or wait triggers the bring-up).
   * While the AI is stopped (paused) none of this happens: the request behaves as it did before unattended phones.
   */
  private async prepareForTask(runId: string, needsSocket = true): Promise<void> {
    if (!this.isClickerHub() || this.state().paused) return;
    const s = await this.ensureRoster().catch(() => this.state());
    const id = this.activeId(s);
    const phone = id ? s.roster?.find((p) => p.id === id) : undefined;
    if (!phone) return;
    const off = this.state().keepAwakeOff[phone.id];
    if (off && off.runId !== runId) this.keepAwakeOn(phone.id);
    await this.opsSettled();
    if (this.state().paused) return;
    const online = this.phoneWs(phone.id) !== null;
    const screen = online ? screenOf(this.state().phones[phone.id]?.state) : undefined;
    if ((needsSocket && !online) || screen === "off" || screen === "locked") {
      const last = this.state().autoBringUpAt[phone.id];
      const cooling = last !== undefined && Date.now() - last < this.bringUpTiming.autoCooldownMs;
      if (!cooling && this.socket("bridge") && this.clickerConnected(this.state(), phone)) {
        this.update((st) => { st.autoBringUpAt[phone.id] = Date.now(); }, false);
        await this.bringUp(phone.id, { unlock: true });
      }
    }
    await this.handsForRun(phone, runId);
    this.keepAwake(phone.id);
  }

  // ── hands: AssistiveTouch on only while Phonepilot works (iPhone) ─────────
  // iOS follows the Keyboard's pointer (taps, long presses, swipes; keys work regardless) only while AssistiveTouch is
  // on, and with it on and the Keyboard away iOS shows its round floating button. So the hub turns it on with the
  // owner's "Phonepilot Hands On" Shortcut (run by keys through Safari: iosRunShortcutSequence, ~13 s, ends on the home
  // screen) right before it needs the pointer, never in the middle of what the AI or the person is looking at:
  //   - an AI run or routine: before its first request is served (prepareForTask → handsForRun), once per run;
  //   - remote control: the person's first pointer command (no server event says "took control"; handsForPerson);
  //   - setup: while the iPhone app's attach sheet waits for AssistiveTouch before its test tap (handsForSetup);
  //   - a bring-up of an offline iPhone, right before its Start Sharing tap (unattendedHost.handsOn).
  // It turns it off ("Phonepilot Hands Off") HANDS_OFF_GRACE_MS after a run ends, or once remote control has been quiet
  // for HANDS_PERSON_IDLE_MS (+ the grace), when nothing else needs the pointer (the alarm: handsOffDue); new work drops
  // the pending off. Off by default: only on an iPhone whose owner turned it on (phones.hands_auto = 1); never on Android, when the Clicker
  // isn't connected to the phone (the state is left as it is), nor on an iPhone not known to be unlocked (its screen
  // doesn't reach the hub): on a passcode prompt every ENTER of the sequence would count as a wrong code.

  /** The served iPhone `phoneId` when the hub may switch its hands now (handsAuto on, Clicker connected to it); else null. */
  private handsPhone(phoneId: string | null | undefined, s: HubState = this.state()): RosterPhone | null {
    const phone = phoneId ? s.roster?.find((p) => p.id === phoneId) : undefined;
    if (!phone || phone.platform !== "ios" || phone.handsAuto !== true) return null;
    return this.clickerConnected(s, phone) ? phone : null;
  }

  /** Runs a sequence as `op`'s: the hub's own commands, stopped between steps by Stop or the deadline. */
  private opRunner(op: UnattendedOp, phoneName: string): (seq: Sequence) => Promise<void> {
    return async (seq) => {
      await runSequence(seq, async (c) => { this.opGuard(op); await this.hubSend(c, phoneName); }, (ms) => this.pause(ms));
      this.opGuard(op);
    };
  }

  /**
   * Runs the hands Shortcut `to` on `phone` through `run` and records where it left AssistiveTouch (a sequence that
   * failed half-way leaves it unknown); `reopen`: then Phonepilot again (the setup sheet), not the home screen.
   */
  private async switchHands(phone: RosterPhone, to: "on" | "off", run: (seq: Sequence) => Promise<void>, reopen = false): Promise<void> {
    console.log(`hub ${this.rigId()}: hands ${to} on ${phone.id}`);
    try {
      await run(iosRunShortcutSequence(IOS_HANDS[to]));
    } catch (e) {
      this.update((s) => { delete s.hands[phone.id]; });
      throw e;
    }
    this.update((s) => { s.hands[phone.id] = to; delete s.handsOffAt[phone.id]; });
    if (reopen) await run(openAppSequence());
  }

  /**
   * Hands on for `phoneId`, as the hub's one unattended op (the person's commands answer busy meanwhile, the AI's wait).
   * False (nothing run) when the hub may not switch this phone (handsPhone), when it left them on already (unless
   * `force`: the phone's app says AssistiveTouch is off), or when the phone isn't known to be unlocked (`unlocked`: the
   * caller knows it is; else its screen must reach the hub). A pending hands off is dropped either way. Callers in the
   * meantime share the one under way.
   */
  private async handsOn(phoneId: string, opts: { reopen?: boolean; unlocked?: boolean; force?: boolean } = {}): Promise<boolean> {
    if (this.state().handsOffAt[phoneId] !== undefined) this.update((s) => { delete s.handsOffAt[phoneId]; }, false);
    const inFlight = this.handsInFlight.get(phoneId);
    if (inFlight) return inFlight;
    const ready = (): RosterPhone | null => {
      const phone = this.handsPhone(phoneId);
      if (!phone || (!opts.force && this.state().hands[phoneId] === "on")) return null;
      return opts.unlocked || this.phoneWs(phoneId) !== null ? phone : null;
    };
    if (!ready()) return false;
    let ran = false;
    const p = this.exclusive("hands", phoneId, null, async (op) => {
      // Again: a bring-up that ran in between may have turned them on.
      const phone = ready();
      if (!phone) return;
      ran = true;
      await this.switchHands(phone, "on", this.opRunner(op, phone.name), opts.reopen);
    }).then(() => ran).finally(() => this.handsInFlight.delete(phoneId));
    this.handsInFlight.set(phoneId, p);
    return p;
  }

  /**
   * A run's request (after any bring-up): hands on, once per run, so it never runs in the middle of the run. Only once
   * the phone's screen reaches the hub (an offline iPhone may be locked); a request before that (a command sent blind)
   * leaves it to the next one. A failure is logged, not the request's: the run's own pointer commands say what is wrong.
   */
  private async handsForRun(phone: RosterPhone, runId: string): Promise<void> {
    if (phone.platform !== "ios" || this.state().handsRun[phone.id] === runId || !this.phoneWs(phone.id)) return;
    this.update((s) => { s.handsRun[phone.id] = runId; }, false);
    await this.handsOn(phone.id).catch((e: unknown) => console.warn(`hub ${this.rigId()}: hands on for run ${runId} failed`, e));
  }

  /**
   * The person's command on `phoneId` (remote control): every command moves a pending hands off to
   * HANDS_PERSON_IDLE_MS + HANDS_OFF_GRACE_MS from now. A pointer command on an iPhone whose hands aren't on (and no
   * task holds it: never in the middle of the AI's work) runs hands on first and is NOT sent: iOS would have ignored it,
   * and the phone is now on the home screen, so it would land on something else. The person gets a busy ack (the
   * website says to try again) and a fresh picture. Null: carry on with the command.
   */
  private async handsForPerson(phoneId: string, cmd: DeviceCommand): Promise<DeviceAck | null> {
    const phone = this.state().roster?.find((p) => p.id === phoneId);
    if (phone?.platform !== "ios") return null;
    const now = Date.now();
    this.update((s) => { s.personAt[phoneId] = now; }, false);
    const pointer = cmd.op === "tap" || cmd.op === "long_press" || cmd.op === "swipe";
    if (pointer && this.state().hands[phoneId] !== "on" && this.handsPhone(phoneId) && this.phoneWs(phoneId)
      && !(await this.runHolds().catch(() => true))) {
      if (this.op) throw new HubError("busy", DeviceHub.busyText(this.op));
      if (await this.handsOn(phoneId)) {
        await this.scheduleHandsOff(phoneId, Date.now() + this.handsIdleMs + this.handsGraceMs);
        return { t: "ack", id: ulid(), ok: false, err: "busy", durMs: 0 };
      }
    }
    await this.scheduleHandsOff(phoneId, now + this.handsIdleMs + this.handsGraceMs);
    return null;
  }

  /**
   * POST /app/setup-progress from an iPhone: while its attach sheet waits for AssistiveTouch (ASSISTIVE_WAIT_DETAIL),
   * hands on and back to Phonepilot, so the sheet sees it on and runs its test tap. The app is in front, so the phone is
   * unlocked; the app says AssistiveTouch is off, so the hub's memory doesn't count (force). Its test tap landing (step
   * test_tap done) proves it on. Not awaited by the caller: the sheet goes on by itself.
   */
  async handsForSetup(phoneId: string, report: { step: string; state: string; detail?: string | undefined }): Promise<void> {
    if (report.step !== "test_tap") return;
    await this.tryRoster();
    if (this.state().roster?.find((p) => p.id === phoneId)?.platform !== "ios") return;
    if (report.state === "done") {
      if (this.state().hands[phoneId] !== "on") this.update((s) => { s.hands[phoneId] = "on"; });
      return;
    }
    if (report.state !== "active" || report.detail !== ASSISTIVE_WAIT_DETAIL || this.op || (await this.runHolds().catch(() => true))) return;
    await this.handsOn(phoneId, { reopen: true, unlocked: true, force: true });
  }

  /** POST /app/test-tap waits for a hands on under way (the setup's), so its tap doesn't land in the middle of it. */
  async handsSettled(phoneId: string): Promise<void> {
    await this.handsInFlight.get(phoneId)?.catch(() => undefined);
  }

  /** Hands off for `phoneId` at `at` at the earliest (a later one already set is kept), when the hub left them on. */
  private async scheduleHandsOff(phoneId: string, at: number): Promise<void> {
    const s = this.state();
    const phone = s.roster?.find((p) => p.id === phoneId);
    if (!phone || phone.platform !== "ios" || phone.handsAuto !== true || s.hands[phoneId] !== "on") return;
    if ((s.handsOffAt[phoneId] ?? 0) >= at) return;
    this.update((st) => { st.handsOffAt[phoneId] = at; }, false);
    await this.scheduleAlarm();
  }

  /**
   * The alarm: every hands off that is due runs when nothing needs the pointer: no run holds the hub (a run's end
   * schedules it again), the person has been quiet for HANDS_PERSON_IDLE_MS, nothing else runs (else a little later).
   * Not after Stop (paused): dropped.
   * Dropped without a try (the state stays as it is) when the hub may not switch the phone now (the Clicker isn't
   * connected to it, the owner turned it off) or the phone's screen doesn't reach the hub (it may be locked).
   */
  private async handsOffDue(now: number): Promise<void> {
    for (const [phoneId, at] of Object.entries(this.state().handsOffAt)) {
      if (at > now) continue;
      const later = (t: number) => this.update((s) => { s.handsOffAt[phoneId] = t; }, false);
      const drop = () => this.update((s) => { delete s.handsOffAt[phoneId]; }, false);
      let holds: boolean;
      try { holds = await this.runHolds(); } catch { later(now + HANDS_RETRY_MS); continue; }
      // A run holds the hub (its end schedules it again), or the owner pressed Stop: nothing is typed after Stop.
      if (holds || this.state().paused) { drop(); continue; }
      const quietAt = (this.state().personAt[phoneId] ?? 0) + this.handsIdleMs;
      if (quietAt > now) { later(quietAt + this.handsGraceMs); continue; }
      if (this.op || this.handsInFlight.size > 0) { later(now + HANDS_RETRY_MS); continue; }
      await this.tryRoster();
      const phone = this.handsPhone(phoneId);
      drop();
      if (!phone || this.state().hands[phoneId] !== "on" || !this.phoneWs(phoneId)) continue;
      await this.exclusive("hands", phoneId, null, async (op) => {
        if (this.state().hands[phoneId] !== "on" || !this.handsPhone(phoneId)) return;
        await this.switchHands(phone, "off", this.opRunner(op, phone.name));
      }).catch((e: unknown) => console.warn(`hub ${this.rigId()}: hands off on ${phoneId} failed`, e));
    }
  }

  /** The phone (of this hub) the Clicker serves now, online and connected to it over Bluetooth; else the reason, in words. */
  private async readyClicker(phoneId: string): Promise<RosterPhone> {
    if (!this.isClickerHub()) throw new HubError("needs_clicker", TEXT.needsClicker);
    const s = await this.ensureRoster();
    const phone = s.roster?.find((p) => p.id === phoneId);
    if (!phone) throw new HubError("not_found", "That phone isn't in your account any more.");
    if (s.activePhoneId !== phone.id) throw new HubError("needs_clicker", TEXT.otherPhone(phone.name));
    if (!this.socket("bridge")) throw new HubError("bridge_offline", TEXT.clickerOffline);
    if (!this.clickerConnected(s, phone)) throw new HubError("bridge_offline", TEXT.notConnected(phone.name));
    return phone;
  }

  /** The hub's own command (bring-up keys, the unlock code): a refused ack becomes an error in words. */
  private async hubSend(cmd: DeviceCommandInput, phoneName: string): Promise<void> {
    const ack = await this.command({ cmd }, "hub");
    if (ack.ok) return;
    if (ack.err === "ble_disconnected") throw new HubError("bridge_offline", TEXT.notConnected(phoneName));
    throw new HubError("internal", "The Phonepilot Keyboard couldn't do that. Try again.");
  }

  private runSeq(seq: Sequence, phoneName: string): Promise<void> {
    return runSequence(seq, (c) => this.hubSend(c, phoneName), (ms) => this.pause(ms));
  }

  /**
   * Types the stored unlock code once, counted as a try of the stop after failures (refused once UNLOCK_STOP_AFTER tries
   * in a row had no evidence the phone opened) and against UNLOCK_MAX_ATTEMPTS per UNLOCK_WINDOW_MS (every caller). The
   * Clicker refuses (bad_command) both when it holds no code and when it is connected to another phone than this one:
   * when the hub knows a code is saved for this phone, it is the second.
   */
  private async typeSecret(phone: RosterPhone, enter: boolean): Promise<void> {
    const now = Date.now();
    if (this.unlockStopped(phone.id)) throw new HubError("phone_locked", TEXT.stoppedTrying(phone.name));
    const minutes = minutesUntilNextTry(this.state().unlockTries[phone.id], now);
    if (minutes !== null) throw new HubError("phone_locked", TEXT.tooManyTries(phone.name, minutes));
    // Counted before it is sent: a code that went out without an ack may still have been typed.
    this.update((s) => {
      s.unlockTries[phone.id] = [...recentTries(s.unlockTries[phone.id], now), now];
      s.unlockFails[phone.id] = (s.unlockFails[phone.id] ?? 0) + 1;
    }, false);
    const ack = await this.command({ cmd: { op: "type_secret", phoneId: phone.id, enter } }, "hub");
    if (ack.ok) return;
    if (ack.err === "bad_command") {
      throw new HubError("phone_locked", this.codeSaved(phone.id) ? TEXT.keyboardOnOtherPhone(phone.name) : TEXT.noCode(phone.name));
    }
    if (ack.err === "ble_disconnected") throw new HubError("bridge_offline", TEXT.notConnected(phone.name));
    throw new HubError("internal", "The Phonepilot Keyboard couldn't type the unlock code. Try again.");
  }

  /** The stop after failures holds for this phone: UNLOCK_STOP_AFTER tries in a row without evidence it opened. */
  private unlockStopped(phoneId: string): boolean {
    return (this.state().unlockFails[phoneId] ?? 0) >= UNLOCK_STOP_AFTER;
  }

  /** Counts a try that typed no code (the blind app-opening on an offline iPhone) toward the stop after failures. */
  private countTry(phoneId: string): void {
    this.update((s) => { s.unlockFails[phoneId] = (s.unlockFails[phoneId] ?? 0) + 1; }, false);
  }

  private codeSaved(phoneId: string): boolean {
    return (this.state().bridge.secrets ?? []).includes(phoneId);
  }

  /** The phone's socket is open, it answers wake_req and it has said what its screen shows. */
  private reportsState(phoneId: string): boolean {
    return this.phoneWs(phoneId) !== null && !!this.state().phones[phoneId]?.caps?.wake && !!this.state().phones[phoneId]?.state;
  }

  /**
   * PUT /api/phones/:phoneId/passcode: hands the code to the Clicker (set_secret) and waits for its ack. The server keeps
   * no code: only whether ENTER must follow it (phones.unlock_enter). "" forgets it. Never logged, never in a run.
   * Saving (or forgetting) it is also how the owner says "try again": the stop after failures starts over.
   */
  async setPasscode(phoneId: string, passcode: string): Promise<void> {
    if (!this.isClickerHub()) throw new HubError("needs_clicker", TEXT.needsClicker);
    const s = await this.ensureRoster();
    if (!s.roster?.some((p) => p.id === phoneId)) throw new HubError("not_found", "That phone isn't in your account any more.");
    if (!this.socket("bridge")) throw new HubError("bridge_offline", TEXT.clickerOffline);
    if (!fwAtLeast(this.fw(s), UNLOCK_FW)) throw new HubError("unsupported_on_platform", TEXT.updateForUnlock);
    const ack = await this.command({ cmd: { op: "set_secret", phoneId, text: passcode } }, "hub");
    if (!ack.ok) throw new HubError("internal", TEXT.codeNotSaved);
    const enter = passcode === "" ? null : needsEnter(passcode);
    await setPhoneUnlockEnter(this.env.DB, phoneId, enter);
    // The Clicker sends a fresh hello with its secrets; until then status follows what it accepted.
    this.update((st) => {
      const p = st.roster?.find((r) => r.id === phoneId);
      if (p) p.unlockEnter = enter;
      const rest = (st.bridge.secrets ?? []).filter((x) => x !== phoneId);
      st.bridge.secrets = passcode === "" ? rest : [...rest, phoneId];
      delete st.unlockFails[phoneId];
    });
  }

  /**
   * POST …/unlock (the owner's) and /internal/rigs/:rigId/unlock (the AI's, `source` "ai": refused while paused). Runs
   * runUnlock as this hub's one unattended op: a phone that reports state gets the code only while it says lit and
   * locked, and nothing at all when it isn't locked after the wake; a phone sharing without state gets it on the
   * caller's word; an offline phone only a code that needs no ENTER. phone_locked when the Clicker holds no code, when
   * the stop after failures holds (before any key, whatever the phone reports), or when the attempt limit is used up
   * (checked before any key when the phone doesn't report state).
   */
  async unlockPhone(phoneId?: string, source: "ai" | "person" = "person"): Promise<RigStatus> {
    if (source === "ai" && this.state().paused) throw new HubError("paused", TEXT.aiStopped);
    const s = await this.ensureRoster().catch(() => this.state());
    const id = phoneId ?? this.activeId(s);
    if (!id) throw new HubError("needs_clicker", "No phone is using this Phonepilot Keyboard. Tap Use it here on a phone first.");
    await this.exclusive("unlock", id, null, async (op) => {
      const phone = await this.readyClicker(id);
      if (!fwAtLeast(this.fw(), UNLOCK_FW)) throw new HubError("unsupported_on_platform", TEXT.updateForUnlock);
      if (!this.codeSaved(id)) throw new HubError("phone_locked", TEXT.noCode(phone.name));
      if (this.unlockStopped(id)) throw new HubError("phone_locked", TEXT.stoppedTrying(phone.name));
      if (!this.reportsState(id)) {
        const minutes = minutesUntilNextTry(this.state().unlockTries[id], Date.now());
        if (minutes !== null) throw new HubError("phone_locked", TEXT.tooManyTries(phone.name, minutes));
      }
      this.keepAwakeOn(id);
      await runUnlock(this.unattendedHost(phone, op), this.bringUpTiming);
    });
    return this.currentStatus();
  }

  /**
   * POST …/lock: the power key when the screen is on or unknown; nothing when the app says it is off. fw ≥ UNLOCK_FW.
   * First the app's keep-awake is released (wake_req keepAwakeS 0, wake:false) and no more is sent until the owner acts on
   * the phone again or another task uses it, so watching it from the website doesn't turn it back on.
   */
  async lockPhone(phoneId: string): Promise<RigStatus> {
    const phone = await this.readyClicker(phoneId);
    if (!fwAtLeast(this.fw(), UNLOCK_FW)) throw new HubError("unsupported_on_platform", "Update the Phonepilot Keyboard to 0.3.5 so it can lock this phone.");
    if (this.op) throw new HubError("busy", DeviceHub.busyText(this.op));
    this.update((s) => { s.keepAwakeOff[phoneId] = { runId: s.activeRunId }; }, false);
    const ws = this.phoneWs(phoneId);
    if (ws && this.state().phones[phoneId]?.caps?.wake) {
      try { ws.send(JSON.stringify(WakeRequest.parse({ t: "wake_req", id: ulid(), keepAwakeS: 0, wake: false }))); } catch { /* closing */ }
    }
    const screen = ws ? screenOf(this.state().phones[phoneId]?.state) : undefined;
    if (screen !== "off") await this.runSeq(LOCK[phone.platform], phone.name);
    return this.currentStatus();
  }

  /**
   * POST …/wake (the owner's) and /internal/rigs/:rigId/wake (the AI's, `source` "ai": refused while paused): a bring-up
   * for `phoneId` (default: the served phone) → the new status.
   */
  async wakePhone(phoneId?: string, input?: { unlock?: boolean }, source: "ai" | "person" = "person"): Promise<RigStatus> {
    if (source === "ai" && this.state().paused) throw new HubError("paused", TEXT.aiStopped);
    const id = phoneId ?? this.activeId(await this.ensureRoster().catch(() => this.state()));
    if (!id) throw new HubError("needs_clicker", "No phone is using this Phonepilot Keyboard. Tap Use it here on a phone first.");
    this.keepAwakeOn(id);
    await this.bringUp(id, { unlock: input?.unlock ?? true });
    return this.currentStatus();
  }

  /**
   * One bring-up at a time per hub; a caller for the same phone joins the one in progress (and gets its outcome).
   * RigStatus.bringUp follows every step (pushed to the UI sockets) and is cleared at the end.
   */
  private async bringUp(phoneId: string, opts: BringUpOptions): Promise<void> {
    await this.ensureRoster().catch(() => undefined);
    await this.exclusive("bring_up", phoneId, { phoneId, step: "waking", startedAt: Date.now() }, async (op) => {
      const phone = await this.readyClicker(phoneId);
      await runBringUp(this.unattendedHost(phone, op), opts, this.bringUpTiming);
    });
  }

  /**
   * Runs `fn` as the hub's one unattended op, after the one running now (a bring-up for the same phone is joined
   * instead). Every wait for an op ends at its deadline: an op still running then answers busy.
   */
  private async exclusive(kind: UnattendedOp["kind"], phoneId: string, info: BringUp | null, fn: (op: UnattendedOp) => Promise<void>): Promise<void> {
    for (;;) {
      const cur = this.op;
      if (!cur) break;
      if (kind === "bring_up" && cur.kind === "bring_up" && cur.phoneId === phoneId) return this.awaitOp(cur, true);
      await this.awaitOp(cur, false);
      if (this.op === cur) throw new HubError("busy", DeviceHub.busyText(cur));
    }
    const phoneName = this.state().roster?.find((p) => p.id === phoneId)?.name ?? "the phone";
    if (info) info.startedAt = Date.now();
    const op: UnattendedOp = { kind, phoneId, phoneName, startedAt: Date.now(), done: Promise.resolve(), abort: null, info, shown: false };
    this.op = op;
    op.done = (async () => {
      try {
        await fn(op);
      } finally {
        if (this.op === op) this.op = null;
        this.broadcastStatus();
      }
    })();
    op.done.catch(() => undefined); // its callers get the error; this keeps it from counting as unhandled
    return this.awaitOp(op, true);
  }

  /**
   * Waits for `op` at most until its deadline (startedAt + deadlineMs). `rethrow`: its error is the caller's, and an op
   * still running at its deadline answers timeout; otherwise both are ignored.
   */
  private async awaitOp(op: UnattendedOp, rethrow: boolean): Promise<void> {
    const rest = Math.max(0, op.startedAt + this.bringUpTiming.deadlineMs - Date.now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((r) => { timer = setTimeout(() => r("late"), rest); });
    try {
      const ended = op.done.then(() => "done" as const, (e: unknown) => { if (rethrow) throw e; return "done" as const; });
      if ((await Promise.race([ended, late])) === "late" && rethrow) throw new HubError("timeout", TEXT.tookTooLong(op.phoneName));
    } finally {
      clearTimeout(timer);
    }
  }

  /** The person-facing busy sentence while `op` runs. */
  private static busyText(op: UnattendedOp): string {
    return op.kind === "hands" ? TEXT.busyHands(op.phoneName) : TEXT.busyWaking(op.phoneName);
  }

  /** Waits until no bring-up or unlock runs on this hub (each at most until its deadline); their errors aren't the caller's. */
  private async opsSettled(): Promise<void> {
    while (this.op) {
      const cur = this.op;
      await this.awaitOp(cur, false);
      if (this.op === cur) return; // past its deadline: it stops at its next step
    }
  }

  /** Throws the op's abort (Stop → paused; past its deadline → timeout); called around every step of a bring-up or unlock. */
  private opGuard(op: UnattendedOp): void {
    if (!op.abort && Date.now() - op.startedAt > this.bringUpTiming.deadlineMs) op.abort = new HubError("timeout", TEXT.tookTooLong(op.phoneName));
    if (op.abort) throw op.abort;
  }

  private unattendedHost(phone: RosterPhone, op: UnattendedOp): BringUpHost {
    const id = phone.id;
    const guard = () => this.opGuard(op);
    const screen = (): ScreenInfo | null => (this.phoneWs(id) ? (this.state().phones[id]?.state ?? null) : null);
    return {
      phone: { id, name: phone.name, platform: phone.platform },
      now: () => Date.now(),
      sleep: async (ms) => { guard(); await this.pause(ms); guard(); },
      setStep: (step: BringUpStep) => {
        guard();
        if (!op.info) return;
        op.info.step = step;
        op.shown = true;
        this.broadcastStatus();
      },
      online: () => this.phoneWs(id) !== null,
      screen,
      hasWake: () => !!this.state().phones[id]?.caps?.wake,
      wakeReq: async (ms) => { guard(); const a = await this.wakeReq(id, ms); guard(); return a; },
      run: async (seq) => {
        await runSequence(seq, async (c) => { guard(); await this.hubSend(c, phone.name); }, (ms) => this.pause(ms));
        guard();
      },
      send: async (cmd) => { guard(); await this.hubSend(cmd, phone.name); guard(); },
      codeSaved: () => this.codeSaved(id),
      unlockEnter: () => this.state().roster?.find((p) => p.id === id)?.unlockEnter ?? null,
      typeSecret: async (enter) => {
        guard();
        await this.typeSecret(this.state().roster?.find((p) => p.id === id) ?? phone, enter);
        guard();
      },
      unlockStopped: () => this.unlockStopped(id),
      countTry: () => this.countTry(id),
      waitFor: async (cond, ms) => {
        guard();
        await this.waitFor(() => cond() || op.abort !== null, ms);
        guard();
        return cond();
      },
      sharePromptSince: (since) => {
        const p = this.sharePrompts.get(id);
        return !!p && p.state === "shown" && p.at >= since;
      },
      sharePoint: () => this.state().roster?.find((p) => p.id === id)?.sharePoint ?? null,
      handsOn: async () => {
        guard();
        const managed = this.handsPhone(id);
        if (!managed || this.state().hands[id] === "on") return false;
        await this.switchHands(managed, "on", this.opRunner(op, phone.name));
        return true;
      },
      check: async () => {
        guard();
        await this.liveFrame({ phoneId: id });
        // A frame from a dark screen is a black JPEG, not an error: a phone that says its screen is off isn't up.
        const st = screen();
        if (st && !st.screenOn) throw new HubError("phone_offline", TEXT.wontWake(phone.name));
        guard();
      },
    };
  }

  /** POST /app/share-prompt: where screen sharing stands on this iPhone; a bring-up waiting for "shown" carries on. */
  async sharePrompt(phoneId: string, state: "shown" | "stopped"): Promise<void> {
    this.sharePrompts.set(phoneId, { state, at: Date.now() });
    this.signal();
  }

  /**
   * POST …/learn-share (iPhone): with x and y, stores that point. Without, while the iPhone is sharing: opens PhoneBridge
   * (Spotlight), taps its "Stop sharing" button, reads where iOS's sheet shows "Stop Broadcast" (Start Broadcast sits in
   * the same place when sharing is off), closes the sheet without stopping (a tap well outside it; a swipe down when it
   * is still there) and goes home. Unverified: whether iOS includes its own sheet in the shared picture.
   */
  async learnShare(phoneId: string, input: { x?: number; y?: number } = {}): Promise<RigStatus> {
    const s = await this.ensureRoster();
    const phone = s.roster?.find((p) => p.id === phoneId);
    if (!phone) throw new HubError("not_found", "That phone isn't in your account any more.");
    if (phone.platform !== "ios") throw new HubError("unsupported_on_platform", TEXT.iphoneOnly);
    let point: { x: number; y: number };
    if (input.x !== undefined && input.y !== undefined) point = { x: input.x, y: input.y };
    else if (input.x !== undefined || input.y !== undefined) throw new HubError("bad_request", "Give both x and y.");
    else {
      await this.readyClicker(phoneId);
      if (this.op) throw new HubError("busy", DeviceHub.busyText(this.op));
      if (!this.phoneWs(phoneId)) throw new HubError("phone_offline", TEXT.notSharing);
      // Its taps need the pointer: hands on first (it opens PhoneBridge anyway), off once the person is done.
      await this.handsOn(phoneId).catch((e: unknown) => console.warn(`hub ${this.rigId()}: hands on for learn-share failed`, e));
      this.update((st) => { st.personAt[phoneId] = Date.now(); }, false);
      await this.scheduleHandsOff(phoneId, Date.now() + this.handsIdleMs + this.handsGraceMs);
      point = await this.findSharePoint(phone);
    }
    await setPhoneSharePoint(this.env.DB, phoneId, point);
    this.update((st) => { const p = st.roster?.find((r) => r.id === phoneId); if (p) p.sharePoint = point; });
    return this.currentStatus();
  }

  private async findSharePoint(phone: RosterPhone): Promise<{ x: number; y: number }> {
    const look = async (): Promise<OcrBox[]> => {
      const ws = this.phoneWs(phone.id);
      if (!ws) throw new HubError("phone_offline", TEXT.notSharing);
      return (await this.askFrame(ws, { ocr: true, a11y: false, settleMs: 300 }, this.frameBaseMs + 300, TEXT.liveTimeout)).ocr;
    };
    await this.runSeq(openAppSequence(), phone.name);
    await this.pause(this.bringUpTiming.appOpenMs);
    const stop = findText(await look(), SHARE_TEXT.stopSharing);
    if (!stop) {
      await this.runSeq(GO_HOME.ios, phone.name).catch(() => undefined);
      throw new HubError("not_found", TEXT.noStopSharing(phone.name));
    }
    await this.hubSend({ op: "tap", ...centreOf(stop) }, phone.name);
    await this.pause(this.bringUpTiming.sheetOpenMs);
    const broadcast = sheetStop(await look());
    // Closing without stopping: the go-home key closes iOS's sheet and leaves the broadcast on (measured on iOS 27); a
    // tap on the backdrop below the card if it is still seen, then a swipe down. No tap unless the sheet is seen.
    await this.runSeq(GO_HOME.ios, phone.name);
    for (const close of [SHEET_OUTSIDE_TAP, SHEET_SWIPE_DOWN]) {
      if (!(await look().then((ocr) => sheetStop(ocr) !== null).catch(() => false))) break;
      await this.hubSend(close, phone.name);
      await this.pause(800);
    }
    await this.runSeq(GO_HOME.ios, phone.name);
    if (!broadcast) throw new HubError("not_found", TEXT.noStopBroadcast(phone.name));
    return centreOf(broadcast);
  }

  // ── run events ───────────────────────────────────────────────────────────
  async appendRunEvent(runId: string, ev: unknown): Promise<StoredRunEvent> {
    const parsed = RunEvent.safeParse(ev);
    if (!parsed.success) throw new HubError("bad_request", parsed.error.issues.map((i) => i.message).join("; "));
    const seq = this.ctx.storage.sql.exec<{ seq: number }>(
      "INSERT INTO run_seq (run_id, seq) VALUES (?, 1) ON CONFLICT(run_id) DO UPDATE SET seq = seq + 1 RETURNING seq", runId).one().seq;
    const stored: StoredRunEvent = { runId, seq, ts: Date.now(), event: parsed.data };
    await insertRunEvent(this.env.DB, stored);
    this.broadcast({ t: "event", event: stored });
    await this.uiRunEvent(runId, parsed.data).catch((e: unknown) => console.warn(`clicker ${this.rigId()}: ui update failed`, e));
    return stored;
  }

  // ── approvals ────────────────────────────────────────────────────────────
  /** Creates a pending approval for a run on this rig; expires (= denied) after APPROVAL_TTL_MS. */
  async createApproval(input: CreateApprovalRequest): Promise<{ approvalId: string }> {
    const id = ulid();
    const now = Date.now();
    this.approvals.insert({ id, run_id: input.runId, summary: input.summary, created_at: now, status: "pending" });
    await insertApproval(this.env.DB, { id, runId: input.runId, rigId: this.rigId(), summary: input.summary, frameKey: input.frameKey,
      status: "pending", createdAt: now, decidedAt: null });
    await setRunStatusIf(this.env.DB, input.runId, "running", "waiting_approval");
    await this.appendRunEvent(input.runId, { type: "approval", approvalId: id, status: "pending", summary: input.summary });
    await this.scheduleAlarm();
    return { approvalId: id };
  }

  /** Current status; while pending, waits up to waitMs for a decision (long poll). */
  async waitApproval(id: string, waitMs = DEFAULT_WAIT_MS): Promise<{ status: ApprovalState }> {
    await this.expireOverdue();
    const row = this.approvals.get(id);
    if (!row) throw new HubError("not_found", "That approval isn't there any more.");
    if (row.status !== "pending" || waitMs <= 0) return { status: row.status };
    const decided = await this.approvals.wait(id, Math.min(waitMs, MAX_WAIT_MS));
    return { status: decided ?? this.approvals.get(id)?.status ?? "pending" };
  }

  /** Decides a pending approval. ok:false (status unchanged) when it was already decided or expired. */
  async decideApproval(id: string, decision: "approved" | "denied"): Promise<{ ok: boolean; status: ApprovalState }> {
    await this.expireOverdue();
    const row = this.approvals.get(id);
    if (!row) throw new HubError("not_found", "That approval isn't there any more.");
    if (!(await this.settle(row, decision))) return { ok: false, status: this.approvals.get(id)!.status };
    return { ok: true, status: decision };
  }

  private async settle(row: { id: string; run_id: string; summary: string }, status: Exclude<ApprovalState, "pending">): Promise<boolean> {
    if (!this.approvals.settle(row.id, status)) return false;
    await decideApprovalRow(this.env.DB, row.id, status);
    await setRunStatusIf(this.env.DB, row.run_id, "waiting_approval", "running");
    await this.appendRunEvent(row.run_id, { type: "approval", approvalId: row.id, status, summary: row.summary });
    return true;
  }

  private async expireOverdue(): Promise<void> {
    for (const row of this.approvals.overdue()) await this.settle(row, "expired");
  }

  /** One alarm for every job: the next approval expiry, the bridge / phone idle checks and the iPhones' hands off. */
  private async scheduleAlarm(): Promise<void> {
    const times = [this.approvals.nextExpiry(), ...this.idleDeadlines().map((d) => d.deadline), ...Object.values(this.state().handsOffAt)]
      .filter((t): t is number => t !== null);
    if (times.length) await this.ctx.storage.setAlarm(Math.min(...times));
  }

  override async alarm(): Promise<void> {
    await this.expireOverdue();
    this.reapIdle();
    await this.handsOffDue(Date.now()).catch((e: unknown) => console.warn(`hub ${this.rigId()}: hands off failed`, e));
    await this.scheduleAlarm();
  }
}
