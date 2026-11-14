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
} from "@esp-auto/contracts";
import { DurableObject } from "cloudflare:workers";
import { ulid } from "ulid";
import {
  type AttachState, clearActivePhoneIf, decideApprovalRow, getClicker, getPhone, getRun, insertApproval, insertRunEvent, isTerminal,
  listClickerPhones, markAttached, phoneIdOfHub, runTaskText, setActivePhoneRow, setClickerHello, setPhonePlatform, setRigPlatform,
  setRunStatusIf,
} from "../db.js";
import { ApprovalBook, DEFAULT_WAIT_MS, MAX_WAIT_MS } from "./approvals.js";
import type { Env } from "../env.js";
import { FRAME_BASE_MS, storeFrame } from "./frames.js";
import { ACK_BASE_MS, ackTimeoutMs, Pending } from "./pending.js";
import { clickerDisplayName, IDLE_RUN, nameFromHello, nextUiRun, type UiCommand, uiCommand, type UiRunState, UiThrottle } from "./ui.js";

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
/** Commands per second per Clicker. */
export const RATE_LIMIT = 10;
/** How long the phone gets to save a screenshot to its gallery. */
export const SAVE_IMAGE_MS = 15_000;
/** How long the phone gets to open an app by name. */
export const LAUNCH_MS = 10_000;
/** The cached roster is reloaded from D1 at least this often. */
export const ROSTER_TTL_MS = 30_000;
/** "Use it here" between two phones of the same kind needs select_phone (fw ≥ 0.3.0). */
export const SAME_KIND_TEXT = "Update the Clicker to 0.3.0 to switch between two iPhones (or two Android phones).";

/** WaitRequest without the envelope: what waitText accepts (plus runId), with the contract defaults. */
export const WaitOptions = WaitRequest.omit({ t: true, id: true });

export { MODE_FOR_PLATFORM };

/** Phone capabilities from its hello that change what the hub may ask of it (absent = false, e.g. iOS). */
interface PhoneCaps { events: boolean; saveImage: boolean; launch: boolean }

/** What one phone's hello said, and when it was last heard from. */
interface PhoneInfo { platform?: Platform; screen?: { w: number; h: number }; appVer?: string; caps?: PhoneCaps; lastSeen: number | null }

/** One of the hub's phones as D1 knows it (phones). */
interface RosterPhone { id: string; name: string; platform: Platform; attach: AttachState | null; setup: SetupProgress }

/** What the Clicker's last hello and events said. */
interface BridgeState { fw?: string; mode?: PointerMode; bleConnected: boolean; lastSeen: number | null; mac?: string;
  hw?: ClickerHw; activePhone?: string | null; peerPhone?: string | null; phones?: string[] }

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
}

/** Stored on the bridge socket: what the hub already asked this connection for (each at most once per target). */
interface BridgeAttachment { modeSent?: PointerMode; selectSent?: string }

const initialState = (): HubState => ({ rigId: null, paused: false, activeRunId: null, bridge: { bleConnected: false, lastSeen: null },
  phones: {}, roster: null, rosterAt: null, activePhoneId: null, clicker: null, modeOverride: null, ui: { ...IDLE_RUN } });

const phoneTag = (phoneId: string): string => `phone:${phoneId}`;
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
  protected readonly pending = new Pending();
  private queue: Promise<unknown> = Promise.resolve();
  private recentSends: number[] = [];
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
        st.roster = mine.map((p) => ({ id: p.id, name: p.name, platform: p.platform, attach: p.attachState, setup: p.setup }));
        st.rosterAt = now;
        st.activePhoneId = mine[0]?.id ?? null;
        st.clicker = null;
      }, false);
    } else {
      const rigId = this.rigId();
      const [phones, clicker] = await Promise.all([listClickerPhones(this.env.DB, rigId), getClicker(this.env.DB, rigId)]);
      next = this.update((st) => {
        st.roster = phones.map((p) => ({ id: p.id, name: p.name, platform: p.platform, attach: p.attachState, setup: p.setup }));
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
      phones: s.roster?.map((p) => ({ id: p.id, name: p.name, platform: p.platform, online: this.socket(phoneTag(p.id)) !== null,
        // On a phone-only hub no Clicker serves the phone, so it is never "active".
        active: clickerHub && p.id === active, lastSeen: phoneLastSeen(p.id), setup: p.setup, attach: p.attach,
        clickerConnected: this.clickerConnected(s, p) })),
      clicker: clickerHub && s.clicker
        ? { id: this.rigId(), name: clickerDisplayName(s.clicker.name, s.bridge.mac), fw, features: clickerFeatures(fw),
          ...(s.bridge.hw ?? s.clicker.hw ? { hw: s.bridge.hw ?? s.clicker.hw } : {}) }
        : null,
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
          activePhone: h.activePhone, peerPhone: h.peerPhone, phones: h.phones };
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
    const hello = PhoneHello.safeParse(msg);
    if (hello.success) {
      const h = hello.data;
      this.update((s) => {
        s.phones[phoneId] = { platform: h.platform, screen: h.screen, appVer: h.appVer,
          caps: { events: h.caps.events, saveImage: h.caps.saveImage, launch: h.caps.launch }, lastSeen: Date.now() };
      });
      await this.adoptPhonePlatform(phoneId, h.platform);
    }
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
    this.command({ cmd: { op: "set_mode", mode: want } }, true).catch((e: unknown) => {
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
    this.command({ cmd: { op: "select_phone", phoneId: want, keep } }, true).catch((e: unknown) => {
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
    if (!this.isClickerHub()) throw new HubError("needs_clicker", "Attach a Clicker so the AI can work on this phone.");
    const s = await this.ensureRoster(true);
    const phone = s.roster?.find((p) => p.id === phoneId);
    if (!phone) throw new HubError("not_found", "That phone isn't in your account any more.");
    if (await this.runHolds()) throw new HubError("busy", "A task is using this Clicker. Stop it or wait for it to finish.");
    const current = s.roster?.find((p) => p.id === s.activePhoneId) ?? null;
    if (!opts.attach && current?.id !== phone.id) {
      if (!s.phones[phone.id]) {
        throw new HubError("bad_request", `${phone.name} hasn't connected yet. Open PhoneBridge on it (on an iPhone, start `
          + "sharing the screen), then try again.");
      }
      if (current && current.platform === phone.platform && !clickerFeatures(this.fw(s)).selectPhone) {
        return { ok: false, conflict: SAME_KIND_TEXT };
      }
    }
    if (!(await setActivePhoneRow(this.env.DB, this.rigId(), phone.id, phone.platform))) throw new HubError("not_found", "Clicker");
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
   * the last one. Deletes its phones row, closes its sockets (CLOSE_REMOVED) and pushes the new status. `conflict`
   * carries the reason for a 409; not_found for a phone of another Clicker.
   */
  async removePhone(phoneId: string): Promise<{ ok: true } | { ok: false; conflict: string }> {
    const s = await this.ensureRoster(true);
    const phone = s.roster?.find((p) => p.id === phoneId);
    if (!phone) throw new HubError("not_found", "That phone isn't in your account any more.");
    if (phone.id === this.activeId(s)) {
      return { ok: false, conflict: `${phone.name} has the Clicker. Tap Use it here on another phone first, then remove this one.` };
    }
    if ((s.roster?.length ?? 0) <= 1) return { ok: false, conflict: `${phone.name} is the only phone on this Clicker.` };
    await this.env.DB.prepare("DELETE FROM phones WHERE id = ? AND clicker_id = ?").bind(phone.id, this.rigId()).run();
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
    this.pending.rejectSocket(ws, () => new HubError(code, role === "phone" ? "The phone isn't connected. Open PhoneBridge on it." : "The Clicker is offline. Check that it is plugged in and on Wi-Fi."));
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
      this.pending.reject(env.id, new HubError("bridge_offline", "The Clicker went offline. Check that it is plugged in and on Wi-Fi."));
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

  private takeRateSlot(): void {
    const now = Date.now();
    this.recentSends = this.recentSends.filter((t) => now - t < 1000);
    if (this.recentSends.length >= RATE_LIMIT) throw new HubError("busy", "Too many actions at once. Wait a moment, then try again.");
    this.recentSends.push(now);
  }

  async sendCommand(input: unknown): Promise<DeviceAck> {
    return this.command(input, false);
  }

  /** `internal`: the hub's own set_mode (syncMode), which doesn't count as a hand-set mode override. */
  private async command(input: unknown, internal: boolean): Promise<DeviceAck> {
    const parsed = CommandInput.safeParse(input);
    if (!parsed.success) throw new HubError("bad_request", parsed.error.issues.map((i) => i.message).join("; "));
    const { cmd, runId } = parsed.data;
    if (this.state().paused) throw new HubError("paused", "The AI was stopped on this phone. Send the task again to carry on.");
    if (!this.isClickerHub()) throw new HubError("bridge_offline", "Attach a Clicker so the AI can work on this phone.");
    const fwNeeded = cmd.op === "select_phone" || cmd.op === "ui" || cmd.op === "set_hw";
    if (fwNeeded && !clickerFeatures(this.fw()).selectPhone) {
      throw new HubError("unsupported_on_platform", "Update the Clicker to use this.");
    }
    this.takeRateSlot();
    return this.enqueue(async () => {
      if (this.state().paused) throw new HubError("paused", "The AI was stopped on this phone. Send the task again to carry on.");
      const ws = this.socket("bridge");
      if (!ws) throw new HubError("bridge_offline", "The Clicker is offline. Check that it is plugged in and on Wi-Fi, then try again.");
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
      if (runId) await this.appendRunEvent(runId, { type: "command", cmd: env.cmd, ack });
      return ack;
    });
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
    this.update((st) => { st.activeRunId = runId; });
    return true;
  }

  /** Clears the active run only if it is still `runId`. */
  async releaseRun(runId: string): Promise<void> {
    if (this.state().activeRunId === runId) this.update((s) => { s.activeRunId = null; });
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
    return this.enqueue(async () => {
      const ws = (await this.activePhoneSocket(phoneId))?.ws;
      if (!ws) throw new HubError("phone_offline", "The phone isn't connected. Open PhoneBridge on it.");
      const req = FrameRequest.parse({ ...opts, t: "frame_req", id: ulid() });
      const reply = this.pending.wait<FrameResponse | FrameError>(req.id, ws, this.frameBaseMs + opts.settleMs, "phone_offline",
        `no frame within ${this.frameBaseMs + opts.settleMs} ms`, () => this.dropSocket(ws, "phone", CLOSE_NO_REPLY, "frame timeout"));
      ws.send(JSON.stringify(req));
      const msg = await reply;
      if (msg.t === "frame_err") {
        throw msg.err === "not_broadcasting" ? new HubError("phone_offline", "The phone isn't sharing its screen. Open PhoneBridge and tap Show screen to the AI.") : new HubError("internal", `frame_err ${msg.err}`);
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
      if (!ws) throw new HubError("phone_offline", "The phone isn't connected. Open PhoneBridge on it.");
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
    if (!phone) throw new HubError("phone_offline", "The phone isn't connected. Open PhoneBridge on it.");
    if (!phone.info?.caps?.[cap]) throw new HubError("unsupported_on_platform", why);
    return phone.ws;
  }

  private static treeFailure(err: TreeError["err"]): HubError {
    return err === "no_tree" ? new HubError("unsupported_on_platform", "PhoneBridge can't see this screen. Turn on Let the AI see the screen in PhoneBridge.")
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
    const { runId: _runId, ...rest } = input ?? {};
    const parsed = TreeOptions.safeParse(rest);
    if (!parsed.success) throw new HubError("bad_request", parsed.error.issues.map((i) => i.message).join("; "));
    const opts = parsed.data;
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
    const { runId: _runId, ...rest } = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
    const parsed = WaitOptions.safeParse(rest);
    if (!parsed.success) throw new HubError("bad_request", parsed.error.issues.map((i) => `${i.path.map(String).join(".")}: ${i.message}`).join("; "));
    const opts = parsed.data;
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
  async saveScreenshot(_input: { runId?: string } | undefined = {}): Promise<{ name: string }> {
    return this.enqueue(async () => {
      const ws = await this.phoneWith("saveImage", "this phone app can't save screenshots to its gallery");
      const req = SaveImageRequest.parse({ t: "save_image_req", id: ulid() });
      const reply = this.pending.wait<SaveImageResponse>(req.id, ws, this.saveImageMs, "timeout", `no save_image reply within ${this.saveImageMs} ms`);
      ws.send(JSON.stringify(req));
      const msg = await reply;
      if (!msg.ok) {
        throw msg.err === "not_broadcasting" ? new HubError("phone_offline", "The phone isn't sharing its screen. Open PhoneBridge and tap Show screen to the AI.")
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
    const { runId: _runId, ...rest } = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
    const parsed = LaunchRequest.pick({ name: true }).safeParse(rest);
    if (!parsed.success) throw new HubError("bad_request", parsed.error.issues.map((i) => `${i.path.map(String).join(".")}: ${i.message}`).join("; "));
    const { name } = parsed.data;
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

  /** One alarm for every job: the next approval expiry and the bridge / phone idle checks. */
  private async scheduleAlarm(): Promise<void> {
    const times = [this.approvals.nextExpiry(), ...this.idleDeadlines().map((d) => d.deadline)].filter((t): t is number => t !== null);
    if (times.length) await this.ctx.storage.setAlarm(Math.min(...times));
  }

  override async alarm(): Promise<void> {
    await this.expireOverdue();
    this.reapIdle();
    await this.scheduleAlarm();
  }
}
