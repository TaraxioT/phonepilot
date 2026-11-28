// Lane A. The Worker's end of the local agent runner (contracts/src/runner.ts): the Agent SDK runs on the user's Mac under
// their own `claude` login and keeps one outbound WebSocket here (WS /ws/runner → this DO, name RUNNER_DO_NAME). The
// socket only carries start/cancel and liveness; runs report through /internal/* over HTTP. This DO also watches every
// run the runner accepted (watchdog.ts), so a runner that goes away can't leave a run "running" forever.
import {
  HubError, RUNNER_STALE_MS, RUNNER_START_TIMEOUT_MS, type RunnerAccepted, type RunnerRejected, type RunnerStatus, RunnerToWorker,
  type StartAgentRun, type WorkerToRunner,
} from "@phonepilot/contracts";
import { DurableObject } from "cloudflare:workers";
import { getRun } from "../db.js";
import type { Env } from "../env.js";
import { Pending } from "../hub/pending.js";
import { failAgentRun, lastEventAt, runVerdict, type RunnerView, type TrackedRun, WATCHDOG_EVERY_S } from "./watchdog.js";

const TAG = "runner";
const RUN_PREFIX = "run:";
/** Close code for a runner socket that a newer runner connection replaced. */
export const CLOSE_REPLACED = 4000;
/** Close code for a runner socket that sent nothing, not even "ping", for RUNNER_STALE_MS. */
export const CLOSE_IDLE = 4003;
export const OFFLINE_DETAIL = "The AI isn't running on your computer. Start the AI on your Mac, then try again.";

/** What the runner last told us; kept in storage so it survives hibernation. */
interface RunnerInfo { host?: string; version?: string; connectedAt?: number; lastSeenAt?: number; activeRunIds?: string[] }

export class AgentRunner extends DurableObject<Env> {
  /** Silence after which the runner counts as offline; tests lower it. */
  staleMs = RUNNER_STALE_MS;
  /** Wait for `accepted`/`rejected`; tests lower it. */
  startTimeoutMs = RUNNER_START_TIMEOUT_MS;
  watchdogEveryMs = WATCHDOG_EVERY_S * 1000;
  private readonly pending = new Pending();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  // ── state ────────────────────────────────────────────────────────────────
  private async info(): Promise<RunnerInfo> {
    return (await this.ctx.storage.get<RunnerInfo>("info")) ?? {};
  }

  private async updateInfo(fn: (i: RunnerInfo) => void): Promise<RunnerInfo> {
    const info = await this.info();
    fn(info);
    await this.ctx.storage.put("info", info);
    return info;
  }

  private openSocket(): WebSocket | null {
    return this.ctx.getWebSockets(TAG).find((ws) => ws.readyState === WebSocket.OPEN) ?? null;
  }

  /** Last time we heard from the runner: its last message, or a later auto-answered "ping". */
  private lastSeen(info: RunnerInfo): number | null {
    let best = info.lastSeenAt ?? null;
    for (const ws of this.ctx.getWebSockets(TAG)) {
      const t = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? null;
      if (t !== null && (best === null || t > best)) best = t;
    }
    return best;
  }

  private isFresh(lastSeen: number | null, now = Date.now()): boolean {
    return lastSeen !== null && now - lastSeen <= this.staleMs;
  }

  /** The runner socket, if it is open and not silent for longer than staleMs. */
  private async liveSocket(): Promise<WebSocket | null> {
    const ws = this.openSocket();
    return ws && this.isFresh(this.lastSeen(await this.info())) ? ws : null;
  }

  private send(ws: WebSocket, msg: WorkerToRunner): boolean {
    try {
      ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  // ── socket ───────────────────────────────────────────────────────────────
  /** The upgrade forwarded by routes/ws.ts (already authenticated). A new runner socket replaces any older one. */
  override async fetch(req: Request): Promise<Response> {
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("expected websocket", { status: 426 });
    for (const old of this.ctx.getWebSockets(TAG)) this.dropSocket(old, CLOSE_REPLACED, "replaced by a newer runner connection");
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server, [TAG]);
    const now = Date.now();
    server.serializeAttachment({ connectedAt: now });
    await this.updateInfo((i) => { i.connectedAt = now; i.lastSeenAt = now; });
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;
    const now = Date.now();
    let raw: unknown;
    try { raw = JSON.parse(message); } catch { raw = undefined; }
    const parsed = RunnerToWorker.safeParse(raw);
    if (!parsed.success) {
      console.warn("runner: ignoring invalid message", message.slice(0, 200));
      await this.updateInfo((i) => { i.lastSeenAt = now; });
      return;
    }
    const msg = parsed.data;
    switch (msg.t) {
      case "hello": {
        const { connectedAt } = (ws.deserializeAttachment() ?? {}) as { connectedAt?: number };
        await this.updateInfo((i) => {
          i.host = msg.host;
          i.version = msg.version;
          i.activeRunIds = msg.activeRunIds;
          i.lastSeenAt = now;
          if (connectedAt) i.connectedAt = connectedAt;
        });
        return;
      }
      case "heartbeat":
        await this.updateInfo((i) => { i.activeRunIds = msg.activeRunIds; i.lastSeenAt = now; });
        return;
      case "accepted": {
        const known = this.pending.resolve(msg.runId, msg);
        await this.updateInfo((i) => {
          i.lastSeenAt = now;
          // The runner has it now, even if its last heartbeat predates the start.
          if (known && !(i.activeRunIds ?? []).includes(msg.runId)) i.activeRunIds = [...(i.activeRunIds ?? []), msg.runId];
        });
        return;
      }
      case "rejected":
        this.pending.resolve(msg.runId, msg);
        await this.updateInfo((i) => { i.lastSeenAt = now; });
        return;
    }
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    this.pending.rejectSocket(ws, () => new HubError("runner_offline", "The AI stopped responding. Start it again on your Mac, then try again."));
    try { ws.close(code, reason); } catch { /* already closed */ }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    this.pending.rejectSocket(ws, () => new HubError("runner_offline", "The AI stopped responding. Start it again on your Mac, then try again."));
  }

  private dropSocket(ws: WebSocket, code: number, reason: string): void {
    this.pending.rejectSocket(ws, () => new HubError("runner_offline", "The AI stopped responding. Start it again on your Mac, then try again."));
    try { ws.close(code, reason); } catch { /* already closed */ }
  }

  // ── RPC ──────────────────────────────────────────────────────────────────
  /**
   * Hands the run to the local runner and resolves once it accepted. Throws runner_offline when no runner is connected,
   * the runner's own code when it rejected the run (e.g. busy), timeout when it didn't answer in time.
   */
  async startRun(input: StartAgentRun): Promise<void> {
    const ws = await this.liveSocket();
    if (!ws) throw new HubError("runner_offline", OFFLINE_DETAIL);
    const reply = this.pending.wait<RunnerAccepted | RunnerRejected>(input.runId, ws, this.startTimeoutMs, "timeout",
      `the local agent runner did not answer within ${this.startTimeoutMs / 1000} s`,
      // It may still start the run after we gave up; the caller marks the run failed, so tell the runner to drop it.
      () => { this.send(ws, { t: "cancel", runId: input.runId }); });
    if (!this.send(ws, { t: "start", run: input })) {
      this.pending.reject(input.runId, new HubError("runner_offline", OFFLINE_DETAIL));
    }
    const res = await reply;
    if (res.t === "rejected") throw new HubError(res.error, res.detail ?? "The AI couldn't start this task. Try again.");
    // From here on the watchdog guarantees the run ends even if the runner goes away. The run is already going, so a
    // failure to arm it must not report a failed start.
    try {
      await this.ctx.storage.put<TrackedRun>(RUN_PREFIX + input.runId, { runId: input.runId, rigId: input.rigId, startedAt: Date.now() });
      await this.armWatchdog();
    } catch (e) {
      console.error("agent watchdog not armed for", input.runId, e instanceof Error ? e.message : e);
    }
  }

  /** Tells the runner to cancel `runId` (if it is connected) and stops watching it. */
  async cancelRun(runId: string): Promise<void> {
    const ws = this.openSocket();
    if (ws) this.send(ws, { t: "cancel", runId });
    await this.ctx.storage.delete(RUN_PREFIX + runId);
  }

  async status(): Promise<RunnerStatus> {
    const info = await this.info();
    const lastSeenAt = this.lastSeen(info);
    const online = this.openSocket() !== null && this.isFresh(lastSeenAt);
    return {
      online,
      ...(info.host !== undefined ? { host: info.host } : {}),
      ...(info.version !== undefined ? { version: info.version } : {}),
      ...(info.connectedAt !== undefined ? { connectedAt: info.connectedAt } : {}),
      ...(lastSeenAt !== null ? { lastSeenAt } : {}),
      activeRunIds: online ? (info.activeRunIds ?? []) : [],
    };
  }

  // ── watchdog ─────────────────────────────────────────────────────────────
  private async armWatchdog(): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + this.watchdogEveryMs);
  }

  /** Fails tracked runs whose runner went offline or lost them, or that stopped making progress. */
  async checkRuns(): Promise<void> {
    const tracked = [...(await this.ctx.storage.list<TrackedRun>({ prefix: RUN_PREFIX })).values()];
    if (!tracked.length) return;
    const info = await this.info();
    const view: RunnerView = { lastSeenAt: this.lastSeen(info), runIds: info.activeRunIds ?? null };
    for (const t of tracked) {
      try {
        const verdict = runVerdict(await getRun(this.env.DB, t.runId), view, await lastEventAt(this.env.DB, t.runId), Date.now(), this.staleMs);
        if (verdict.kind === "ok") continue;
        if (verdict.kind === "fail") {
          console.error("watchdog: failing run", t.runId, verdict.summary);
          const ws = this.openSocket();
          if (ws) this.send(ws, { t: "cancel", runId: t.runId });
          await failAgentRun(this.env, t.rigId, t.runId, verdict.summary);
        }
        await this.ctx.storage.delete(RUN_PREFIX + t.runId);
      } catch (e) {
        console.error("watchdog: checking", t.runId, "failed; retrying next time", e instanceof Error ? e.message : e);
      }
    }
  }

  override async alarm(): Promise<void> {
    await this.checkRuns();
    // A socket that went silent is half-open: close it so the runner reconnects.
    const ws = this.openSocket();
    if (ws && !this.isFresh(this.lastSeen(await this.info()))) this.dropSocket(ws, CLOSE_IDLE, "silent for too long");
    if ((await this.ctx.storage.list({ prefix: RUN_PREFIX, limit: 1 })).size) {
      await this.ctx.storage.setAlarm(Date.now() + this.watchdogEveryMs);
    }
  }
}
