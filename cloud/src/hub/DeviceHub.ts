// Lane C. One per rig: holds the bridge, phone and UI WebSockets; serializes commands and frame requests.
import {
  BridgeEvent, BridgeHello, ClipboardRequest, ClipboardSet, CmdEnvelope, CommandInput, type DeviceAck, DeviceAck as DeviceAckSchema,
  type Frame, FrameError, FrameOptions, FrameRequest, FrameResponse, HubError, PhoneAck, PhoneHello, type Platform, PointerMode, RigStatus,
  RunEvent, type StoredRunEvent, type UiMessage, type ApprovalState, type CreateApprovalRequest,
  LaunchRequest, LaunchResponse, SaveImageRequest, SaveImageResponse, TreeError, TreeOptions, TreeRequest, TreeResponse, type TreeSnapshot, WaitRequest, WaitResponse,
  type WaitTextResult,
} from "@esp-auto/contracts";
import { DurableObject } from "cloudflare:workers";
import { ulid } from "ulid";
import { decideApprovalRow, getRig, getRun, insertApproval, insertRunEvent, isTerminal, setRigPlatform, setRunStatusIf } from "../db.js";
import { ApprovalBook, DEFAULT_WAIT_MS, MAX_WAIT_MS } from "./approvals.js";
import type { Env } from "../env.js";
import { FRAME_BASE_MS, storeFrame } from "./frames.js";
import { ACK_BASE_MS, ackTimeoutMs, Pending } from "./pending.js";

export type SocketRole = "bridge" | "phone" | "ui";
export const ROLE_HEADER = "X-Hub-Role";
export const RIG_HEADER = "X-Rig-Id";
/** Close code sent to a bridge or phone socket that a newer connection replaced. */
export const CLOSE_REPLACED = 4000;
/** Close code for a bridge socket whose token was rotated (POST /app/bridge-token); it must reconnect with the new token. */
export const CLOSE_TOKEN_ROTATED = 4001;
/** Close code for a phone or bridge socket that didn't answer a request in time (frame or ack): treated as half-open. */
export const CLOSE_NO_REPLY = 4002;
/** Close code for a phone or bridge socket that sent nothing, not even "ping", for IDLE_MS. */
export const CLOSE_IDLE = 4003;
/** The phone apps ping every 10 s and the firmware every 20 s; a socket silent this long is treated as gone. */
export const IDLE_MS = 30_000;
/** Commands per second per rig. */
export const RATE_LIMIT = 10;
/** How long the phone gets to save a screenshot to its gallery. */
export const SAVE_IMAGE_MS = 15_000;
/** How long the phone gets to open an app by name. */
export const LAUNCH_MS = 10_000;

/** WaitRequest without the envelope: what waitText accepts (plus runId), with the contract defaults. */
export const WaitOptions = WaitRequest.omit({ t: true, id: true });

/** Phone capabilities from its hello that change what the hub may ask of it (absent = false, e.g. iOS). */
interface PhoneCaps { events: boolean; saveImage: boolean; launch: boolean }

interface HubState {
  rigId: string | null;
  platform: Platform | null;
  paused: boolean;
  activeRunId: string | null;
  bridge: { fw?: string; mode?: PointerMode; bleConnected: boolean; lastSeen: number | null };
  phone: { platform?: Platform; screen?: { w: number; h: number }; appVer?: string; caps?: PhoneCaps; lastSeen: number | null };
}

const initialState = (): HubState => ({ rigId: null, platform: null, paused: false, activeRunId: null,
  bridge: { bleConnected: false, lastSeen: null }, phone: { lastSeen: null } });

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
  protected readonly pending = new Pending();
  private queue: Promise<unknown> = Promise.resolve();
  private recentSends: number[] = [];
  protected readonly approvals: ApprovalBook;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS hub_state (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS run_seq (run_id TEXT PRIMARY KEY, seq INTEGER NOT NULL);`);
    this.approvals = new ApprovalBook(ctx.storage.sql);
  }

  // ── state ────────────────────────────────────────────────────────────────
  protected state(): HubState {
    const row = this.ctx.storage.sql.exec<{ v: string }>("SELECT v FROM hub_state WHERE k = 'state'").toArray()[0];
    return row ? { ...initialState(), ...JSON.parse(row.v) } : initialState();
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

  /** The rig's platform from D1 (cached), falling back to the phone's hello. */
  protected async platform(): Promise<Platform | null> {
    const s = this.state();
    if (s.platform) return s.platform;
    const rig = await getRig(this.env.DB, this.rigId());
    const platform = rig?.platform ?? s.phone.platform ?? null;
    if (platform) this.update((st) => { st.platform = platform; }, false);
    return platform;
  }

  protected socket(role: SocketRole): WebSocket | null {
    return this.ctx.getWebSockets(role).find((ws) => ws.readyState === WebSocket.OPEN) ?? null;
  }

  private lastSeen(role: "bridge" | "phone", stored: number | null): number | null {
    let best = stored;
    for (const ws of this.ctx.getWebSockets(role)) {
      const t = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? null;
      if (t !== null && (best === null || t > best)) best = t;
    }
    return best;
  }

  private currentStatus(): RigStatus {
    const s = this.state();
    const bridgeOnline = this.socket("bridge") !== null;
    const phoneOnline = this.socket("phone") !== null;
    return RigStatus.parse({
      rigId: this.rigId(), paused: s.paused, activeRunId: s.activeRunId,
      bridge: { online: bridgeOnline, fw: s.bridge.fw, mode: s.bridge.mode, bleConnected: bridgeOnline && s.bridge.bleConnected,
        lastSeen: this.lastSeen("bridge", s.bridge.lastSeen) },
      phone: { online: phoneOnline, platform: s.phone.platform, screen: s.phone.screen, appVer: s.phone.appVer,
        lastSeen: this.lastSeen("phone", s.phone.lastSeen) },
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
    const rigId = req.headers.get(RIG_HEADER);
    if (rigId && this.state().rigId !== rigId) this.update((s) => { s.rigId = rigId; }, false);

    if (role !== "ui") {
      for (const old of this.ctx.getWebSockets(role)) {
        this.socketGone(old, role);
        try { old.close(CLOSE_REPLACED, "replaced by a newer connection"); } catch { /* already closed */ }
      }
    }
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server, [role]);
    if (role === "ui") server.send(JSON.stringify({ t: "status", status: this.currentStatus() } satisfies UiMessage));
    else this.update((s) => { s[role].lastSeen = Date.now(); });
    if (role !== "ui") await this.scheduleAlarm();
    return new Response(null, { status: 101, webSocket: client });
  }

  private roleOf(ws: WebSocket): SocketRole | null {
    const tag = this.ctx.getTags(ws)[0];
    return tag === "bridge" || tag === "phone" || tag === "ui" ? tag : null;
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const role = this.roleOf(ws);
    if (role === null || role === "ui" || typeof message !== "string") return;
    this.update((s) => { s[role].lastSeen = Date.now(); }, false);
    let msg: unknown;
    try { msg = JSON.parse(message); } catch { return; }
    if (typeof msg !== "object" || msg === null || !("t" in msg)) return;
    if (role === "bridge") this.onBridgeMessage(msg);
    else await this.onPhoneMessage(msg);
  }

  private onBridgeMessage(msg: object): void {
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
      this.update((s) => { s.bridge = { fw: h.fw, mode: h.mode, bleConnected: h.bleConnected, lastSeen: now }; });
      return;
    }
    const evt = BridgeEvent.safeParse(msg);
    if (evt.success) {
      const e = evt.data;
      this.update((s) => {
        s.bridge.lastSeen = now;
        if (e.kind === "ble_connected") s.bridge.bleConnected = true;
        if (e.kind === "ble_disconnected") s.bridge.bleConnected = false;
        if (e.kind === "mode_changed") {
          const mode = PointerMode.safeParse(e.detail);
          if (mode.success) s.bridge.mode = mode.data;
        }
      });
    }
  }

  protected async onPhoneMessage(msg: object): Promise<void> {
    const t = (msg as { t?: unknown }).t;
    const id = (msg as { id?: unknown }).id;
    const schema = t === "frame" ? FrameResponse : t === "frame_err" ? FrameError : t === "ack" ? PhoneAck : t === "tree" ? TreeResponse
      : t === "tree_err" ? TreeError : t === "wait" ? WaitResponse : t === "save_image" ? SaveImageResponse : t === "launch" ? LaunchResponse
      : null;
    if (schema) {
      const parsed = schema.safeParse(msg);
      if (parsed.success) this.pending.resolve(parsed.data.id, parsed.data);
      else if (typeof id === "string") this.pending.reject(id, new HubError("internal", `invalid ${t} from phone`));
      this.update((s) => { s.phone.lastSeen = Date.now(); }, false);
      return;
    }
    const hello = PhoneHello.safeParse(msg);
    if (hello.success) {
      const h = hello.data;
      this.update((s) => {
        s.phone = { platform: h.platform, screen: h.screen, appVer: h.appVer,
          caps: { events: h.caps.events, saveImage: h.caps.saveImage, launch: h.caps.launch }, lastSeen: Date.now() };
      });
      await this.adoptPlatform(h.platform);
    }
  }

  /**
   * The phone's hello is authoritative for the rig's platform (one-click "Add phone" creates every rig as android):
   * when it differs from the cached / D1 platform, D1 and the cache are corrected. A D1 failure is logged and retried
   * on the next hello (the cache only changes once D1 has).
   */
  private async adoptPlatform(platform: Platform): Promise<void> {
    if (this.state().platform === platform) return;
    try {
      await setRigPlatform(this.env.DB, this.rigId(), platform);
    } catch (e) {
      console.error(`rig ${this.rigId()}: could not store platform ${platform}`, e);
      return;
    }
    this.update((s) => { s.platform = platform; }, false);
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

  /** When the open socket goes stale unless it sends something; null when none is open. */
  private idleDeadline(role: "bridge" | "phone"): number | null {
    if (!this.socket(role)) return null;
    return (this.lastSeen(role, this.state()[role].lastSeen) ?? Date.now()) + this.idleMs(role);
  }

  /** Closes the bridge / phone socket that has sent nothing (auto-answered pings included) for its idle limit. */
  private reapIdle(now = Date.now()): void {
    for (const role of ["bridge", "phone"] as const) {
      const ws = this.socket(role);
      const deadline = this.idleDeadline(role);
      if (ws && deadline !== null && now >= deadline) this.dropSocket(ws, role, CLOSE_IDLE, `${role} idle`);
    }
  }

  private socketGone(ws: WebSocket, role: "bridge" | "phone"): void {
    const code = role === "bridge" ? "bridge_offline" : "phone_offline";
    this.pending.rejectSocket(ws, () => new HubError(code, `${role} disconnected`));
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
    if (this.recentSends.length >= RATE_LIMIT) throw new HubError("busy", `more than ${RATE_LIMIT} commands per second`);
    this.recentSends.push(now);
  }

  async sendCommand(input: unknown): Promise<DeviceAck> {
    const parsed = CommandInput.safeParse(input);
    if (!parsed.success) throw new HubError("bad_request", parsed.error.issues.map((i) => i.message).join("; "));
    const { cmd, runId } = parsed.data;
    if (this.state().paused) throw new HubError("paused", "rig is paused");
    this.takeRateSlot();
    return this.enqueue(async () => {
      if (this.state().paused) throw new HubError("paused", "rig is paused");
      const ws = this.socket("bridge");
      if (!ws) throw new HubError("bridge_offline", "no bridge connected");
      const env = CmdEnvelope.parse({ t: "cmd", id: ulid(), cmd });
      const reply = this.pending.wait<DeviceAck>(env.id, ws, ackTimeoutMs(env.cmd, this.ackBaseMs), "timeout", `no ack for ${env.cmd.op}`,
        () => this.dropSocket(ws, "bridge", CLOSE_NO_REPLY, "ack timeout"));
      ws.send(JSON.stringify(env));
      const ack = await reply;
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
    return this.currentStatus();
  }

  async status(): Promise<RigStatus> {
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
   * Asks the phone for a fresh frame once everything queued before it has been acked, stores the JPEG in R2 and
   * returns it. Rejects phone_offline (no phone, not broadcasting, or no frame within frameBaseMs + settleMs).
   */
  async getFrame(input: (Partial<FrameOptions> & { runId?: string }) | undefined = {}): Promise<Frame> {
    const { runId, ...rest } = input ?? {};
    const parsed = FrameOptions.safeParse(rest);
    if (!parsed.success) throw new HubError("bad_request", parsed.error.issues.map((i) => i.message).join("; "));
    const opts = parsed.data;
    return this.enqueue(async () => {
      const ws = this.socket("phone");
      if (!ws) throw new HubError("phone_offline", "no phone connected");
      const req = FrameRequest.parse({ ...opts, t: "frame_req", id: ulid() });
      const reply = this.pending.wait<FrameResponse | FrameError>(req.id, ws, this.frameBaseMs + opts.settleMs, "phone_offline",
        `no frame within ${this.frameBaseMs + opts.settleMs} ms`, () => this.dropSocket(ws, "phone", CLOSE_NO_REPLY, "frame timeout"));
      ws.send(JSON.stringify(req));
      const msg = await reply;
      if (msg.t === "frame_err") {
        throw msg.err === "not_broadcasting" ? new HubError("phone_offline", "phone is not broadcasting") : new HubError("internal", `frame_err ${msg.err}`);
      }
      const frame = await storeFrame(this.env.FRAMES, this.rigId(), msg);
      if (runId) await this.appendRunEvent(runId, { type: "frame", frameKey: frame.frameKey, w: frame.w, h: frame.h });
      return frame;
    });
  }

  /** Android only: sets the phone's clipboard (in command order). */
  async setClipboard(text: string): Promise<void> {
    const parsed = ClipboardRequest.safeParse({ text });
    if (!parsed.success) throw new HubError("bad_request", "clipboard text must be a string of at most 4000 characters");
    if ((await this.platform()) === "ios") throw new HubError("unsupported_on_platform", "clipboard_set is Android only");
    return this.enqueue(async () => {
      const ws = this.socket("phone");
      if (!ws) throw new HubError("phone_offline", "no phone connected");
      const msg = ClipboardSet.parse({ t: "clipboard_set", id: ulid(), text: parsed.data.text });
      const reply = this.pending.wait<PhoneAck>(msg.id, ws, this.frameBaseMs, "timeout", "no clipboard ack");
      ws.send(JSON.stringify(msg));
      const ack = await reply;
      if (!ack.ok) throw new HubError("internal", "phone refused clipboard_set");
    });
  }

  // ── tree, phone-side waits and gallery screenshots (no image reaches the hub) ──
  /** The open phone socket, or phone_offline; unsupported_on_platform when the phone lacks `cap` (iOS, older apps). */
  private phoneWith(cap: keyof PhoneCaps, why: string): WebSocket {
    const ws = this.socket("phone");
    if (!ws) throw new HubError("phone_offline", "no phone connected");
    if (!this.state().phone.caps?.[cap]) throw new HubError("unsupported_on_platform", why);
    return ws;
  }

  private static treeFailure(err: TreeError["err"]): HubError {
    return err === "no_tree" ? new HubError("unsupported_on_platform", "the Android accessibility service (PhoneBridge layout) is off")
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
      const ws = this.phoneWith("events", "this phone app can't send its layout without a screenshot");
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
      const ws = this.phoneWith("events", "this phone app can't wait for text on the phone");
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
      const ws = this.phoneWith("saveImage", "this phone app can't save screenshots to its gallery");
      const req = SaveImageRequest.parse({ t: "save_image_req", id: ulid() });
      const reply = this.pending.wait<SaveImageResponse>(req.id, ws, this.saveImageMs, "timeout", `no save_image reply within ${this.saveImageMs} ms`);
      ws.send(JSON.stringify(req));
      const msg = await reply;
      if (!msg.ok) {
        throw msg.err === "not_broadcasting" ? new HubError("phone_offline", "screen capture is off on the phone")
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
      const ws = this.phoneWith("launch", "this phone app can't open apps by name; open it from the home screen instead");
      const req = LaunchRequest.parse({ t: "launch_req", id: ulid(), name });
      const reply = this.pending.wait<LaunchResponse>(req.id, ws, this.launchMs, "timeout", `no launch reply within ${this.launchMs} ms`);
      ws.send(JSON.stringify(req));
      const msg = await reply;
      if (msg.ok) return { pkg: msg.pkg ?? name, label: msg.label ?? msg.pkg ?? name };
      if (msg.err === "not_found") throw new HubError("not_found", `no app called ${name} on the phone`);
      if (msg.err === "ambiguous") {
        const list = (msg.candidates ?? []).map((c) => `${c.label} (${c.pkg})`).join(", ");
        throw new HubError("bad_request", `several apps match ${name}${list ? `: ${list}` : ""}`);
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
    if (!row) throw new HubError("not_found", `approval ${id}`);
    if (row.status !== "pending" || waitMs <= 0) return { status: row.status };
    const decided = await this.approvals.wait(id, Math.min(waitMs, MAX_WAIT_MS));
    return { status: decided ?? this.approvals.get(id)?.status ?? "pending" };
  }

  /** Decides a pending approval. ok:false (status unchanged) when it was already decided or expired. */
  async decideApproval(id: string, decision: "approved" | "denied"): Promise<{ ok: boolean; status: ApprovalState }> {
    await this.expireOverdue();
    const row = this.approvals.get(id);
    if (!row) throw new HubError("not_found", `approval ${id}`);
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
    const times = [this.approvals.nextExpiry(), this.idleDeadline("bridge"), this.idleDeadline("phone")].filter((t): t is number => t !== null);
    if (times.length) await this.ctx.storage.setAlarm(Math.min(...times));
  }

  override async alarm(): Promise<void> {
    await this.expireOverdue();
    this.reapIdle();
    await this.scheduleAlarm();
  }
}
