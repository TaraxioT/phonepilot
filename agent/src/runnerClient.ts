// The runner's one outbound WebSocket to the Worker (contracts/src/runner.ts):
//   WS ${HUB_BASE_URL}/ws/runner, Authorization: Bearer INTERNAL_TOKEN.
// It only carries start/cancel and liveness; runs report over the Worker's /internal/* HTTP routes, so losing the socket
// never stops a run. Reconnects forever with capped, jittered backoff and says hello (with the active runs) every time.
import {
  RUNNER_HEARTBEAT_MS, RUNNER_PROTOCOL, type RunnerToWorker, type StartAgentRun, WorkerToRunner,
} from "@phonepilot/contracts";

/** The slice of the WHATWG WebSocket the client uses (Node's global WebSocket fits). */
export interface WsLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}
export type WsFactory = (url: string, headers: Record<string, string>) => WsLike;

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(h: unknown): void;
}

const WS_OPEN = 1;
/** A socket that has not opened by now is given up and retried (undici's own handshake limit is 300 s). */
export const HANDSHAKE_TIMEOUT_MS = 15_000;

/**
 * Node's global WebSocket (undici) accepts a non-standard `headers` init option; verified on Node 26 against a local
 * upgrade handler, which saw the Authorization header.
 */
export const nodeWebSocket: WsFactory = (url, headers) =>
  new (WebSocket as unknown as new (url: string, init: { headers: Record<string, string> }) => WsLike)(url, { headers });

const realTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as NodeJS.Timeout),
};

export interface RunnerClientOptions {
  /** HUB_BASE_URL (http/https); the socket goes to its ws/wss form + /ws/runner. */
  hubBaseUrl: string;
  token: string;
  version: string;
  host: string;
  /** Runs one agent session to completion and emits its own `done` event; rejections are only logged. */
  startRun(input: StartAgentRun, signal: AbortSignal): Promise<void>;
  /** Called whenever the number of active runs changes (keeps the Mac awake while > 0). */
  onActiveChange?(count: number): void;
  connect?: WsFactory;
  timers?: Timers;
  random?: () => number;
  log?: (msg: string) => void;
  heartbeatMs?: number;
  /** No frame from the Worker (not even a pong) for this long = dead socket; reconnect. */
  staleMs?: number;
  /** The socket must open within this long, else it is closed and retried with backoff (default HANDSHAKE_TIMEOUT_MS). */
  handshakeMs?: number;
  backoff?: { initialMs: number; maxMs: number };
}

interface ActiveRun {
  /** The phone the run works on (phoneId; a start from an older Worker has none, so its hub id stands in). */
  phoneKey: string;
  /** The hub (the phone's Clicker) the server resolved: two phones sharing one Clicker can't run at once. */
  hubId: string;
  /** The phone in logs and rejections ("iQOO", phone ph_…, the phone on hub …). */
  label: string;
  ctl: AbortController;
  done: Promise<void>;
}

/** A start's phone key: its phoneId, else (an older Worker) its hub id. */
export const phoneKeyOf = (run: Pick<StartAgentRun, "phoneId" | "rigId">): string => run.phoneId ?? `hub:${run.rigId}`;

/** How a start's phone is named in logs and rejections. */
export function phoneLabelOf(run: Pick<StartAgentRun, "phoneId" | "phoneName" | "rigId">): string {
  if (run.phoneName?.trim()) return `"${run.phoneName.trim()}"`;
  return run.phoneId ? `phone ${run.phoneId}` : `the phone on hub ${run.rigId}`;
}

export const runnerSocketUrl = (hubBaseUrl: string): string => `${hubBaseUrl.replace(/\/+$/, "").replace(/^http/, "ws")}/ws/runner`;

/** Full-jitter-ish backoff: between half and all of min(max, initial * 2^attempt). */
export function backoffDelay(attempt: number, initialMs: number, maxMs: number, random: () => number): number {
  const base = Math.min(maxMs, initialMs * 2 ** Math.min(attempt, 30));
  return Math.round(base / 2 + (random() * base) / 2);
}

export class RunnerClient {
  private readonly active = new Map<string, ActiveRun>();
  private ws: WsLike | null = null;
  private stopped = false;
  private attempt = 0;
  private reconnectTimer: unknown = null;
  private heartbeatTimer: unknown = null;
  private handshakeTimer: unknown = null;
  private lastInboundAt = 0;
  private state: "idle" | "connecting" | "open" | "waiting" = "idle";
  private readonly timers: Timers;
  private readonly connectWs: WsFactory;
  private readonly log: (msg: string) => void;
  private readonly heartbeatMs: number;
  private readonly staleMs: number;
  private readonly handshakeMs: number;
  private readonly backoff: { initialMs: number; maxMs: number };
  private readonly random: () => number;
  private now = (): number => Date.now();

  constructor(private readonly opts: RunnerClientOptions & { now?: () => number }) {
    this.timers = opts.timers ?? realTimers;
    this.connectWs = opts.connect ?? nodeWebSocket;
    this.log = opts.log ?? ((m) => console.log(m));
    this.heartbeatMs = opts.heartbeatMs ?? RUNNER_HEARTBEAT_MS;
    this.staleMs = opts.staleMs ?? this.heartbeatMs * 3;
    this.handshakeMs = opts.handshakeMs ?? HANDSHAKE_TIMEOUT_MS;
    this.backoff = opts.backoff ?? { initialMs: 1000, maxMs: 30_000 };
    this.random = opts.random ?? Math.random;
    if (opts.now) this.now = opts.now;
  }

  get activeRunIds(): string[] {
    return [...this.active.keys()];
  }

  get connected(): boolean {
    return this.state === "open";
  }

  start(): void {
    this.stopped = false;
    this.open();
  }

  /** Closes the socket for good. Active runs keep going; use stopAll to end them. */
  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer !== null) this.timers.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.stopHeartbeat();
    this.clearHandshake();
    const ws = this.ws;
    this.ws = null;
    this.state = "idle";
    if (ws) {
      ws.onclose = ws.onmessage = ws.onerror = ws.onopen = null;
      try {
        ws.close(1000, "runner stopping");
      } catch {
        // already closed
      }
    }
  }

  /** Aborts every active run with `reason` and waits up to waitMs for them to post their done events. */
  async stopAll(reason: unknown, waitMs: number): Promise<void> {
    const done = [...this.active.values()].map((r) => r.done);
    for (const r of this.active.values()) r.ctl.abort(reason);
    let t: unknown;
    await Promise.race([Promise.allSettled(done), new Promise<void>((r) => (t = this.timers.setTimeout(r, waitMs)))]);
    this.timers.clearTimeout(t);
  }

  /** Bare "ping"; the Worker answers "pong" without waking its DO. */
  ping(): void {
    this.sendRaw("ping");
  }

  private send(msg: RunnerToWorker): void {
    this.sendRaw(JSON.stringify(msg));
  }

  private sendRaw(data: string): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WS_OPEN) return;
    try {
      ws.send(data);
    } catch (e) {
      this.log(`runner socket: send failed: ${e instanceof Error ? e.message : e}`);
    }
  }

  private open(): void {
    if (this.stopped) return;
    this.reconnectTimer = null;
    this.state = "connecting";
    const url = runnerSocketUrl(this.opts.hubBaseUrl);
    let ws: WsLike;
    try {
      ws = this.connectWs(url, { Authorization: `Bearer ${this.opts.token}` });
    } catch (e) {
      this.log(`runner socket: cannot connect to ${url}: ${e instanceof Error ? e.message : e}`);
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    this.handshakeTimer = this.timers.setTimeout(() => {
      this.handshakeTimer = null;
      if (this.ws !== ws || this.state !== "connecting") return;
      this.log(`runner socket: no answer from ${url} within ${Math.round(this.handshakeMs / 1000)} s; retrying`);
      ws.onclose = ws.onmessage = ws.onerror = ws.onopen = null;
      this.ws = null;
      try {
        ws.close(4000, "handshake timeout");
      } catch {
        // not open yet, or already closed
      }
      this.scheduleReconnect();
    }, this.handshakeMs);
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.clearHandshake();
      this.state = "open";
      this.attempt = 0;
      this.lastInboundAt = this.now();
      this.log(`runner socket: connected to ${url}${this.active.size ? ` (${this.active.size} active run(s))` : ""}`);
      this.send({ t: "hello", protocol: RUNNER_PROTOCOL, version: this.opts.version, host: this.opts.host, activeRunIds: this.activeRunIds });
      this.startHeartbeat(ws);
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      this.lastInboundAt = this.now();
      this.onMessage(ev.data);
    };
    ws.onerror = () => {
      // The close event follows with the code; logging both would double every failure.
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      const wasOpen = this.state === "open";
      this.ws = null;
      this.stopHeartbeat();
      this.clearHandshake();
      this.log(`runner socket: ${wasOpen ? "disconnected" : "connect failed"} (code ${ev.code}${ev.reason ? ` ${ev.reason}` : ""})` +
        `${this.active.size ? `; ${this.active.size} run(s) continue over HTTP` : ""}`);
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) return;
    const delay = backoffDelay(this.attempt++, this.backoff.initialMs, this.backoff.maxMs, this.random);
    this.state = "waiting";
    this.log(`runner socket: reconnecting in ${(delay / 1000).toFixed(1)} s`);
    this.reconnectTimer = this.timers.setTimeout(() => this.open(), delay);
  }

  private startHeartbeat(ws: WsLike): void {
    this.stopHeartbeat();
    this.heartbeatTimer = this.timers.setInterval(() => {
      if (this.ws !== ws) return;
      if (this.now() - this.lastInboundAt > this.staleMs) {
        this.log(`runner socket: nothing from the Worker for ${Math.round(this.staleMs / 1000)} s; reconnecting`);
        ws.onclose = ws.onmessage = ws.onerror = ws.onopen = null;
        this.ws = null;
        this.stopHeartbeat();
        try {
          ws.close(4000, "stale");
        } catch {
          // already closed
        }
        this.scheduleReconnect();
        return;
      }
      this.send({ t: "heartbeat", activeRunIds: this.activeRunIds });
      this.ping();
    }, this.heartbeatMs);
  }

  private clearHandshake(): void {
    if (this.handshakeTimer !== null) this.timers.clearTimeout(this.handshakeTimer);
    this.handshakeTimer = null;
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) this.timers.clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private onMessage(data: unknown): void {
    if (data === "pong") return;
    if (typeof data !== "string") {
      this.log("runner socket: ignoring a non-text frame");
      return;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(data);
    } catch {
      this.log("runner socket: ignoring a frame that is not JSON");
      return;
    }
    const parsed = WorkerToRunner.safeParse(raw);
    if (!parsed.success) {
      // A start we cannot read still gets an answer when it names a runId, so the Worker does not wait for a timeout.
      const runId = (raw as { t?: unknown; run?: { runId?: unknown } } | null)?.run?.runId;
      if ((raw as { t?: unknown } | null)?.t === "start" && typeof runId === "string") {
        this.send({ t: "rejected", runId, error: "bad_request", detail: parsed.error.message.slice(0, 500) });
      }
      this.log(`runner socket: ignoring an invalid message: ${parsed.error.message.slice(0, 200)}`);
      return;
    }
    const msg = parsed.data;
    if (msg.t === "start") this.onStart(msg.run);
    else this.onCancel(msg.runId);
  }

  private onStart(input: StartAgentRun): void {
    if (this.active.has(input.runId)) {
      this.send({ t: "accepted", runId: input.runId });
      return;
    }
    // One run per phone, and one per hub: a Clicker serves one phone at a time, so two phones sharing it can't run at
    // once. Phones on different Clickers run side by side.
    const phoneKey = phoneKeyOf(input);
    const label = phoneLabelOf(input);
    const samePhone = [...this.active].find(([, r]) => r.phoneKey === phoneKey);
    const sameHub = samePhone ?? [...this.active].find(([, r]) => r.hubId === input.rigId);
    if (sameHub) {
      const [otherId, other] = sameHub;
      const detail = samePhone ? `run ${otherId} is already working on ${label}`
        : `run ${otherId} is using the Phonepilot Keyboard on ${other.label}; a Keyboard works on one phone at a time`;
      this.log(`run ${input.runId} rejected: ${detail}`);
      this.send({ t: "rejected", runId: input.runId, error: "busy", detail });
      return;
    }
    const ctl = new AbortController();
    const entry: ActiveRun = { phoneKey, hubId: input.rigId, label, ctl, done: Promise.resolve() };
    this.active.set(input.runId, entry);
    this.log(`run ${input.runId} started on ${label} (${input.phoneId ? `hub ${input.rigId}, ` : ""}${input.kind})`);
    entry.done = (async () => this.opts.startRun(input, ctl.signal))()
      .catch((e) => this.log(`run ${input.runId} crashed: ${e instanceof Error ? (e.stack ?? e.message) : e}`))
      .finally(() => {
        this.active.delete(input.runId);
        this.log(`run ${input.runId} ended`);
        this.opts.onActiveChange?.(this.active.size);
      });
    this.send({ t: "accepted", runId: input.runId });
    this.opts.onActiveChange?.(this.active.size);
  }

  private onCancel(runId: string): void {
    const run = this.active.get(runId);
    if (!run) return;
    this.log(`run ${runId} cancel requested`);
    // A plain abort = the user's cancel (runAgent maps RunStop reasons to failures instead).
    run.ctl.abort();
  }
}
