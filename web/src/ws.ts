// UI WebSocket: /api/rigs/:rigId/ws pushes RigStatus and StoredRunEvent as bare JSON (see docs/contract-changes.md).
// One shared connection per rig, ref-counted across components, reconnecting with backoff.
import { RigStatus, StoredRunEvent } from "@esp-auto/contracts";
import { useEffect, useSyncExternalStore } from "react";

export type RigSocketState = { status: RigStatus | null; events: StoredRunEvent[]; connected: boolean };
type Listener = () => void;
type EventListener = (e: StoredRunEvent) => void;
type StatusListener = (s: RigStatus) => void;

const EMPTY: RigSocketState = { status: null, events: [], connected: false };
const MAX_EVENTS = 2000;
const PING_MS = 20_000;

export function rigSocketUrl(rigId: string, loc: Location = window.location): string {
  const proto = loc.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${loc.host}/api/rigs/${encodeURIComponent(rigId)}/ws`;
}

/** Tells the two pushed shapes apart by schema; anything else (e.g. "pong") is ignored. */
export function parseSocketMessage(data: unknown): { kind: "event"; event: StoredRunEvent } | { kind: "status"; status: RigStatus } | null {
  if (typeof data !== "string" || !data.startsWith("{")) return null;
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    return null;
  }
  const ev = StoredRunEvent.safeParse(json);
  if (ev.success) return { kind: "event", event: ev.data };
  const st = RigStatus.safeParse(json);
  if (st.success) return { kind: "status", status: st.data };
  return null;
}

/** Inserts by (runId, seq), dropping duplicates, keeping seq order within each run. */
export function mergeEvents(list: StoredRunEvent[], e: StoredRunEvent): StoredRunEvent[] {
  if (list.some((x) => x.runId === e.runId && x.seq === e.seq)) return list;
  const next = [...list, e].sort((a, b) => (a.runId === b.runId ? a.seq - b.seq : a.ts - b.ts || a.seq - b.seq));
  return next.length > MAX_EVENTS ? next.slice(next.length - MAX_EVENTS) : next;
}

class RigChannel {
  state: RigSocketState = EMPTY;
  private refs = 0;
  private socket: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private eventListeners = new Set<EventListener>();
  private statusListeners = new Set<StatusListener>();
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  constructor(readonly rigId: string) {}

  retain() {
    if (this.refs++ === 0) this.open();
  }
  release() {
    if (--this.refs === 0) this.close();
  }
  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  onEvent(l: EventListener) {
    this.eventListeners.add(l);
    return () => void this.eventListeners.delete(l);
  }
  onStatus(l: StatusListener) {
    this.statusListeners.add(l);
    return () => void this.statusListeners.delete(l);
  }

  private set(patch: Partial<RigSocketState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  private open() {
    if (typeof WebSocket === "undefined") return;
    const ws = new WebSocket(rigSocketUrl(this.rigId));
    this.socket = ws;
    ws.addEventListener("open", () => {
      if (this.socket !== ws) return;
      this.retry = 0;
      this.set({ connected: true });
      this.pingTimer = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send("ping"), PING_MS);
    });
    ws.addEventListener("message", (m) => {
      if (this.socket !== ws) return;
      const msg = parseSocketMessage(m.data);
      if (!msg) return;
      if (msg.kind === "status") {
        this.set({ status: msg.status });
        for (const l of this.statusListeners) l(msg.status);
      } else {
        this.set({ events: mergeEvents(this.state.events, msg.event) });
        for (const l of this.eventListeners) l(msg.event);
      }
    });
    ws.addEventListener("close", () => {
      if (this.socket !== ws) return;
      this.clearPing();
      this.socket = null;
      this.set({ connected: false });
      if (this.refs > 0) {
        const delay = Math.min(15_000, 500 * 2 ** this.retry++);
        this.retryTimer = setTimeout(() => this.refs > 0 && this.open(), delay);
      }
    });
  }

  private clearPing() {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  private close() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.clearPing();
    const ws = this.socket;
    this.socket = null;
    ws?.close();
    this.state = { ...this.state, connected: false };
  }
}

const channels = new Map<string, RigChannel>();
export function rigChannel(rigId: string): RigChannel {
  let c = channels.get(rigId);
  if (!c) channels.set(rigId, (c = new RigChannel(rigId)));
  return c;
}

/** Test helper: forget every channel (sockets must already be released). */
export function resetRigChannels() {
  channels.clear();
}

/** Live status and run events for one rig. `rigId` null keeps the hook inert. */
export function useRigSocket(rigId: string | null): RigSocketState {
  const channel = rigId ? rigChannel(rigId) : null;
  useEffect(() => {
    if (!channel) return;
    channel.retain();
    return () => channel.release();
  }, [channel]);
  return useSyncExternalStore(
    channel ? channel.subscribe : noopSubscribe,
    () => (channel ? channel.state : EMPTY),
    () => EMPTY,
  );
}

/** Side effects on pushed messages (cache updates, invalidations). Holds the socket open while mounted. */
export function useRigSocketEffects(rigId: string | null, on: { event?: EventListener; status?: StatusListener }) {
  const { event, status } = on;
  useEffect(() => {
    if (!rigId) return;
    const c = rigChannel(rigId);
    c.retain();
    const offs = [event && c.onEvent(event), status && c.onStatus(status)];
    return () => {
      for (const off of offs) off?.();
      c.release();
    };
  }, [rigId, event, status]);
}

const noopSubscribe = () => () => {};
