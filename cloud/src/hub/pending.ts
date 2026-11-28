// Lane C. Requests waiting for a reply on a WebSocket (command acks, frames, clipboard acks): id → resolver + timer.
import { type DeviceCommand, HubError, type HubErrorCode } from "@phonepilot/contracts";

/** How long the bridge spends executing a command (the part of the ack timeout beyond the 5000 ms base). */
export function expectedDurationMs(cmd: DeviceCommand): number {
  switch (cmd.op) {
    case "tap": case "long_press": return cmd.holdMs;
    case "swipe": return cmd.durationMs;
    case "type": return cmd.text.length * cmd.charDelayMs;
    default: return 0;
  }
}

export const ACK_BASE_MS = 5000;
export const ackTimeoutMs = (cmd: DeviceCommand, base = ACK_BASE_MS): number => base + expectedDurationMs(cmd);

interface Entry {
  ws: WebSocket;
  resolve(msg: unknown): void;
  reject(e: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export class Pending {
  private readonly map = new Map<string, Entry>();

  /**
   * Registers `id` before the request is sent; rejects with `onTimeout` after `timeoutMs`, after calling `expired`.
   * Reusing an id that is still waiting supersedes it: the old waiter's timer stops and it rejects with internal.
   */
  wait<T>(id: string, ws: WebSocket, timeoutMs: number, onTimeout: HubErrorCode, detail: string, expired?: () => void): Promise<T> {
    this.reject(id, new HubError("internal", "superseded"));
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.map.delete(id);
        try { expired?.(); } catch { /* best effort */ }
        reject(new HubError(onTimeout, detail));
      }, timeoutMs);
      this.map.set(id, { ws, timer, resolve: resolve as (m: unknown) => void, reject });
    });
  }

  /** Delivers a reply. Returns false for an unknown id (late or duplicate reply). */
  resolve(id: string, msg: unknown): boolean {
    const e = this.map.get(id);
    if (!e) return false;
    clearTimeout(e.timer);
    this.map.delete(id);
    e.resolve(msg);
    return true;
  }

  reject(id: string, err: Error): void {
    const e = this.map.get(id);
    if (!e) return;
    clearTimeout(e.timer);
    this.map.delete(id);
    e.reject(err);
  }

  /** Fails everything that was sent on `ws` (the socket closed or was replaced). */
  rejectSocket(ws: WebSocket, err: () => Error): void {
    for (const [id, e] of this.map) if (e.ws === ws) this.reject(id, err());
  }

  get size(): number {
    return this.map.size;
  }
}
