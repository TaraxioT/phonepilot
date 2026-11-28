// The live layer: one UI socket per phone (ws.ts) feeding the query cache, a store of run events as they stream, each
// phone's newest screen, notifications when a task finishes, unread counts and the Clicker system messages. Mounted
// once by the app shell (useLiveSync). Nothing here reloads the page; it patches what changed and refetches only the
// lists a change makes stale.
import { HUB_CLOSE, type PhoneListResponse, type PhoneSummary, type RigStatus, type Run, type RunListResponse,
  type StoredRunEvent } from "@phonepilot/contracts";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { api, keys, knownRun, patchPhone, putRun, usePhones, useRuns } from "./api";
import { notifyDone } from "./notify";
import { applyStatus } from "./phones";
import { addNote, adoptPhones, markOpened, type SystemNote, useOpened } from "./prefs";
import { phoneChannel, setSocketHandlers } from "./ws";

// ── A tiny external store ─────────────────────────────────────────────────────────────────────────────────────────
type Store = {
  events: Map<string, StoredRunEvent[]>;
  frames: Map<string, { frameKey: string; w: number; h: number; ts: number }>;
  statuses: Map<string, RigStatus>;
  connected: Map<string, boolean>;
  version: number;
};
const store: Store = { events: new Map(), frames: new Map(), statuses: new Map(), connected: new Map(), version: 0 };
const listeners = new Set<() => void>();
function bump() {
  store.version++;
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const useVersion = () => useSyncExternalStore(subscribe, () => store.version, () => 0);

/** Test helper. */
export function resetLive() {
  store.events.clear();
  store.frames.clear();
  store.statuses.clear();
  store.connected.clear();
  panelPolled.clear();
  viewing = null;
  bump();
}

/** Inserts by seq, dropping duplicates (two phones on one Clicker hear the same events). True when it was new. */
function addEvent(e: StoredRunEvent): boolean {
  const list = store.events.get(e.runId) ?? [];
  if (list.some((x) => x.seq === e.seq)) return false;
  store.events.set(e.runId, [...list, e].sort((a, b) => a.seq - b.seq));
  return true;
}

/** Stored events (from GET /api/runs/:id) merged with what the sockets pushed, by seq. */
export function mergeRunEvents(...lists: StoredRunEvent[][]): StoredRunEvent[] {
  const bySeq = new Map<number, StoredRunEvent>();
  for (const list of lists) for (const e of list) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

export function useLiveEvents(runId: string | null): StoredRunEvent[] {
  useVersion();
  return runId ? (store.events.get(runId) ?? EMPTY) : EMPTY;
}
const EMPTY: StoredRunEvent[] = [];

/** The phone's newest screen: a frame from a task, or a snapshot (setLatestFrame). */
export function useLatestFrame(phoneId: string) {
  useVersion();
  return store.frames.get(phoneId) ?? null;
}
export function setLatestFrame(phoneId: string, frame: { frameKey: string; w: number; h: number; ts: number }) {
  const cur = store.frames.get(phoneId);
  if (cur && (cur.frameKey === frame.frameKey || cur.ts > frame.ts)) return;
  store.frames.set(phoneId, frame);
  bump();
}

/** Phones whose open right panel refreshes the screen every few seconds already: the sidebar's slower poll skips them. */
const panelPolled = new Set<string>();
export function setPanelPolling(phoneId: string, on: boolean) {
  if (on) panelPolled.add(phoneId);
  else panelPolled.delete(phoneId);
}
export const isPanelPolling = (phoneId: string) => panelPolled.has(phoneId);

/** The last hub status this phone's socket pushed (PhoneBridge version, screen size). */
export function useHubStatus(phoneId: string): RigStatus | null {
  useVersion();
  return store.statuses.get(phoneId) ?? null;
}

// ── Which conversation is on screen (notifications, read state) ───────────────────────────────────────────────────
let viewing: string | null = null;
export function setViewing(phoneId: string | null) {
  viewing = phoneId;
  if (phoneId) markOpened(phoneId);
}
const pageVisible = () => typeof document === "undefined" || document.visibilityState === "visible";

// ── Clicker changes become system messages ────────────────────────────────────────────────────────────────────────
/** The system message for a change of a phone's Clicker, or null when nothing worth saying changed. */
export function clickerNote(before: PhoneSummary, after: PhoneSummary, at = Date.now()): SystemNote | null {
  const a = before.clicker;
  const b = after.clicker;
  const name = b.name ?? a.name ?? "Phonepilot Keyboard";
  if (a.state === b.state) return null;
  if (b.state === "none") return { at, text: `${a.name ?? "Phonepilot Keyboard"} detached`, glyph: "none" };
  if (b.state === "pending") return { at, text: `Attaching ${name}. Finish on the phone.`, glyph: "base" };
  if (b.state === "here") return { at, text: a.state === "elsewhere" ? `${name} moved to ${after.name}` : `${name} attached`, glyph: "attached" };
  return { at, text: `${name} moved to ${b.onPhone?.name ?? "another phone"}`, glyph: "elsewhere" };
}

// ── Sync ──────────────────────────────────────────────────────────────────────────────────────────────────────────
function debounce(fn: () => void, ms: number) {
  let t: ReturnType<typeof setTimeout> | null = null;
  return () => {
    if (t) clearTimeout(t);
    t = setTimeout(() => {
      t = null;
      fn();
    }, ms);
  };
}

function phoneOfRun(qc: QueryClient, runId: string, socketPhone: string): string | null {
  const run = knownRun(qc, runId);
  if (run?.phoneId) return run.phoneId;
  const st = store.statuses.get(socketPhone);
  if (st?.activeRunId === runId) return st.phones?.find((p) => p.active)?.id ?? socketPhone;
  return null;
}

/** Runs the live layer while mounted: one socket per phone, every push applied to the cache. */
export function useLiveSync(onOpenPhone: (phoneId: string) => void) {
  const qc = useQueryClient();
  const phones = usePhones();
  const ids = useMemo(() => (phones.data?.phones ?? []).map((p) => p.id).sort().join(","), [phones.data]);

  // Phones seen for the first time start read.
  useEffect(() => {
    if (ids) adoptPhones(ids.split(","));
  }, [ids]);

  // Clicker changes, whoever made them (this window, the phone, another window), become system messages.
  useEffect(() => {
    let prev = new Map((qc.getQueryData<PhoneListResponse>(keys.phones)?.phones ?? []).map((p) => [p.id, p]));
    return qc.getQueryCache().subscribe((e) => {
      if (e.type !== "updated" || e.query.queryKey[0] !== keys.phones[0] || e.query.queryKey.length !== 1) return;
      const next = (e.query.state.data as PhoneListResponse | undefined)?.phones ?? [];
      for (const p of next) {
        const before = prev.get(p.id);
        const note = before ? clickerNote(before, p) : null;
        if (note) addNote(p.id, note);
      }
      prev = new Map(next.map((p) => [p.id, p]));
    });
  }, [qc]);

  useEffect(() => {
    const refreshPhones = debounce(() => void qc.invalidateQueries({ queryKey: keys.phones }), 300);
    const fetching = new Set<string>();

    const onDone = (phoneId: string, run: Run | undefined, e: StoredRunEvent) => {
      if (e.event.type !== "done") return;
      const ev = e.event;
      if (run) {
        const ended: Run = { ...run, status: ev.outcome, summary: ev.summary, endedAt: e.ts };
        putRun(qc, ended);
        patchPhone(qc, phoneId, (p) => ({ ...p, activeRunId: p.activeRunId === run.id ? null : p.activeRunId,
          lastActivity: { runId: run.id, text: run.prompt ?? p.lastActivity?.text ?? "Task", status: ev.outcome, at: run.startedAt } }));
      }
      void qc.invalidateQueries({ queryKey: keys.runs(phoneId) });
      void qc.invalidateQueries({ queryKey: keys.runs() });
      refreshPhones();
      const phone = qc.getQueryData<PhoneListResponse>(keys.phones)?.phones.find((p) => p.id === phoneId);
      const watching = viewing === phoneId && pageVisible() && (typeof document === "undefined" || document.hasFocus());
      if (viewing === phoneId && pageVisible()) markOpened(phoneId, e.ts + 1);
      if (!watching) notifyDone({ runId: e.runId, phoneName: phone?.name ?? run?.phoneName ?? "your phone", outcome: ev.outcome,
        summary: ev.summary, onClick: () => onOpenPhone(phoneId) });
    };

    const routeEvent = (phoneId: string, e: StoredRunEvent) => {
      let run = knownRun(qc, e.runId);
      if (e.event.type === "frame") setLatestFrame(phoneId, { frameKey: e.event.frameKey, w: e.event.w, h: e.event.h, ts: e.ts });
      if (e.event.type === "status" && run) {
        run = { ...run, status: e.event.status };
        putRun(qc, run);
      }
      onDone(phoneId, run, e);
    };

    setSocketHandlers({
      status: (phoneId, st) => {
        store.statuses.set(phoneId, st);
        bump();
        const list = qc.getQueryData<PhoneListResponse>(keys.phones);
        if (!list) return;
        let stale = false;
        const listed = new Set(st.phones?.map((p) => p.id) ?? []);
        for (const id of listed) if (!list.phones.some((p) => p.id === id)) stale = true;
        const next = list.phones.map((p) => {
          if (listed.has(p.id)) return applyStatus(p, st);
          if (p.hubId === st.rigId && st.phones) stale = true; // it left this hub
          return p;
        });
        qc.setQueryData<PhoneListResponse>(keys.phones, { phones: next });
        if (stale) refreshPhones();
        // A task this window didn't start (a schedule, another window): fetch its row.
        if (st.activeRunId && !knownRun(qc, st.activeRunId)) {
          const owner = st.phones?.find((p) => p.active)?.id ?? phoneId;
          void qc.invalidateQueries({ queryKey: keys.runs(owner) });
          void qc.invalidateQueries({ queryKey: keys.runs() });
        }
      },
      event: (socketPhone, e) => {
        if (!addEvent(e)) return;
        bump();
        const phoneId = phoneOfRun(qc, e.runId, socketPhone);
        if (phoneId) return routeEvent(phoneId, e);
        if (fetching.has(e.runId)) return;
        fetching.add(e.runId);
        void api.run(e.runId).then((d) => {
          qc.setQueryData(keys.run(e.runId), d);
          putRun(qc, d.run);
          // Replay what arrived while the row was on its way, in order.
          for (const ev of store.events.get(e.runId) ?? []) if (d.run.phoneId) routeEvent(d.run.phoneId, ev);
        }, () => undefined).finally(() => fetching.delete(e.runId));
      },
      closed: (_phoneId, code) => {
        if (code === HUB_CLOSE.moved || code === HUB_CLOSE.removed) refreshPhones();
      },
      connected: (phoneId, connected) => {
        const was = store.connected.get(phoneId);
        store.connected.set(phoneId, connected);
        // Back after a drop: what streamed meanwhile is in the stored events.
        if (connected && was === false) {
          void qc.invalidateQueries({ queryKey: keys.runs(phoneId) });
          void qc.invalidateQueries({ queryKey: ["run"] });
        }
      },
    });
    return () => setSocketHandlers(null);
  }, [qc, onOpenPhone]);

  // One socket per phone while it is in the list. The old set is released only after the new one is retained, so a
  // phone joining or leaving doesn't close and reopen every other phone's socket (and lose what streams meanwhile).
  useEffect(() => {
    if (!ids) return;
    const channels = ids.split(",").map((id) => phoneChannel(id));
    for (const c of channels) c.retain();
    return () => {
      queueMicrotask(() => {
        for (const c of channels) c.release();
      });
    };
  }, [ids]);
}

/** Finished tasks per phone that ended after the conversation was last read. */
export function useUnread(): Record<string, number> {
  const runs = useRuns();
  const opened = useOpened();
  return useMemo(() => countUnread(runs.data, opened), [runs.data, opened]);
}

export function countUnread(runs: RunListResponse | undefined, opened: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of runs?.runs ?? []) {
    if (!r.phoneId || r.endedAt === null) continue;
    const since = opened[r.phoneId];
    if (since === undefined || r.endedAt <= since) continue;
    out[r.phoneId] = (out[r.phoneId] ?? 0) + 1;
  }
  return out;
}

export const ACTIVE_STATUSES = new Set(["queued", "running", "waiting_approval"]);
