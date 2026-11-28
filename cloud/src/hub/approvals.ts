// Lane C. Per-rig approval bookkeeping inside the DeviceHub: DO SQLite rows, long-poll waiters, TTL expiry.
import { APPROVAL_TTL_MS, type ApprovalState } from "@phonepilot/contracts";

export const MAX_WAIT_MS = 60_000;
export const DEFAULT_WAIT_MS = 25_000;

export interface ApprovalRow { id: string; run_id: string; summary: string; created_at: number; status: ApprovalState }

export class ApprovalBook {
  private readonly waiters = new Map<string, Set<(s: ApprovalState) => void>>();

  constructor(private readonly sql: SqlStorage) {
    sql.exec(`CREATE TABLE IF NOT EXISTS approvals (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, summary TEXT NOT NULL,
      created_at INTEGER NOT NULL, status TEXT NOT NULL)`);
  }

  insert(row: ApprovalRow): void {
    this.sql.exec("INSERT INTO approvals (id, run_id, summary, created_at, status) VALUES (?, ?, ?, ?, ?)",
      row.id, row.run_id, row.summary, row.created_at, row.status);
  }

  get(id: string): ApprovalRow | null {
    return this.sql.exec<Record<string, SqlStorageValue>>("SELECT * FROM approvals WHERE id = ?", id).toArray()[0] as ApprovalRow | undefined ?? null;
  }

  /** Pending rows past their TTL. */
  overdue(now = Date.now()): ApprovalRow[] {
    return this.sql.exec<Record<string, SqlStorageValue>>("SELECT * FROM approvals WHERE status = 'pending' AND created_at <= ?",
      now - APPROVAL_TTL_MS).toArray() as unknown as ApprovalRow[];
  }

  /** When the next pending approval expires, or null. */
  nextExpiry(): number | null {
    const row = this.sql.exec<{ c: number | null }>("SELECT MIN(created_at) AS c FROM approvals WHERE status = 'pending'").one();
    return row.c === null ? null : row.c + APPROVAL_TTL_MS;
  }

  /** pending → status. False when it was already decided. */
  settle(id: string, status: Exclude<ApprovalState, "pending">): boolean {
    const cur = this.sql.exec("UPDATE approvals SET status = ? WHERE id = ? AND status = 'pending'", status, id);
    cur.toArray();
    const changed = cur.rowsWritten > 0;
    if (changed) {
      for (const w of this.waiters.get(id) ?? []) w(status);
      this.waiters.delete(id);
    }
    return changed;
  }

  /** Resolves with the new status when settled, or null after `ms`. */
  wait(id: string, ms: number): Promise<ApprovalState | null> {
    return new Promise((resolve) => {
      const set = this.waiters.get(id) ?? new Set();
      const done = (s: ApprovalState | null) => {
        clearTimeout(timer);
        set.delete(waiter);
        if (!set.size) this.waiters.delete(id);
        resolve(s);
      };
      const waiter = (s: ApprovalState) => done(s);
      const timer = setTimeout(() => done(null), ms);
      set.add(waiter);
      this.waiters.set(id, set);
    });
  }
}
