// One phone's conversation: your tasks as your messages, the AI's replies streaming in, setup and Clicker events as
// system messages; the composer pinned at the bottom; the right panel beside it.
import type { PhoneSummary, Run, RunListResponse } from "@phonepilot/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ChevronLeft, Maximize2, PanelRight, Search } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router";
import { api, keys, patchPhone, putRun, useRecipes, useRuns, usePhones, useUseClicker } from "../api";
import { STOP_TASK, useCompact, useMedia, useShell } from "../components/AppShell";
import { Composer, composerBlock, modKey } from "../components/Composer";
import { MyMessage, SystemMessage, TaskReply, useFirstSeen } from "../components/Messages";
import { RightPanel } from "../components/RightPanel";
import { sheetOpen } from "../components/Sheet";
import { LoopMini } from "../components/Loop";
import { Button } from "../components/ui";
import { errorText, isNeedsClicker } from "../errors";
import { ACTIVE_STATUSES, setViewing, useLiveEvents } from "../live";
import { askForNotifications } from "../notify";
import { headerLine, SETUP_STEPS, stepTitle } from "../phones";
import { setLastPhone, setPanelOpen, type SystemNote, useNotes, usePanelOpen } from "../prefs";

type Pending = { id: string; prompt: string; at: number; state: "sending" | "failed"; error?: string };
type Item =
  | { key: string; at: number; kind: "task"; run: Run }
  | { key: string; at: number; kind: "pending"; pending: Pending }
  | { key: string; at: number; kind: "system"; note: SystemNote };

const DEFAULT_CHIPS = {
  android: ["Check the battery", "Turn on Do Not Disturb", "What's the latest notification?"],
  ios: ["Check the battery", "Turn on Do Not Disturb", "What's on the home screen?"],
} as const;

/** Setup steps the phone reported, as system messages ("Setup: AI can see the screen"). */
function setupNotes(phone: PhoneSummary): SystemNote[] {
  // Once the phone is ready, one line says so; the steps before it are only news while setup is going on.
  const ready = phone.setup.ready;
  if (ready?.state === "done") return [{ at: ready.at, glyph: "base", text: "Setup done: ready for tasks" }];
  const out: SystemNote[] = [];
  for (const step of SETUP_STEPS) {
    const rec = phone.setup[step];
    if (!rec || (rec.state !== "done" && rec.state !== "failed")) continue;
    const title = stepTitle(step, phone.platform);
    out.push({ at: rec.at, glyph: "base", text: rec.state === "done" ? `Setup: ${title}` : `Setup: ${title} didn't finish${rec.detail ? `. ${rec.detail}` : ""}` });
  }
  return out;
}

/** Recent tasks first, then suggestions, at most 4, none repeated. */
function chipsFor(phone: PhoneSummary, runs: Run[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const take = (text: string, max: number) => {
    if (seen.has(text) || out.length >= max) return;
    seen.add(text);
    out.push(text);
  };
  for (const r of runs) if (r.prompt) take(r.prompt, 2);
  for (const c of DEFAULT_CHIPS[phone.platform]) take(c, 4);
  return out;
}

/** Keeps the newest message in view when the reader is at the bottom; otherwise offers "New messages". */
function useStickToBottom(dep: unknown) {
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [behind, setBehind] = useState(false);
  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    if (atBottom.current) setBehind(false);
  }, []);
  const toBottom = useCallback(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    atBottom.current = true;
    setBehind(false);
  }, []);
  useLayoutEffect(() => {
    if (atBottom.current) toBottom();
    else setBehind(true);
  }, [dep, toBottom]);
  // Images and steps grow the column after layout: follow them while at the bottom.
  useEffect(() => {
    const el = scroller.current?.firstElementChild;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (atBottom.current) toBottom();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [toBottom]);
  return { scroller, onScroll, behind, toBottom };
}

export function PhoneView() {
  const phoneId = useParams().phoneId!;
  const phones = usePhones();
  const phone = phones.data?.phones.find((p) => p.id === phoneId);
  if (phones.isSuccess && !phone) return <Navigate to="/" replace />;
  if (!phone) return <div className="conversation loading" aria-busy="true" />;
  return <Conversation key={phone.id} phone={phone} allPhones={phones.data!.phones} />;
}

function Conversation({ phone, allPhones }: { phone: PhoneSummary; allPhones: PhoneSummary[] }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const shell = useShell();
  const compact = useCompact();
  const wide = useMedia("(min-width: 1200px)");
  const panelPref = usePanelOpen();
  const [overlayPanel, setOverlayPanel] = useState(false);
  const panelOpen = wide ? panelPref : overlayPanel;
  const runs = useRuns(phone.id);
  const recipes = useRecipes();
  const notes = useNotes()[phone.id];
  const [pending, setPending] = useState<Pending[]>([]);
  const [draft, setDraft] = useState("");
  const [stopping, setStopping] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const use = useUseClicker(phone.id);

  useEffect(() => {
    setViewing(phone.id);
    setLastPhone(phone.id);
    const onVisible = () => document.visibilityState === "visible" && setViewing(phone.id);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      setViewing(null);
    };
  }, [phone.id]);

  const sorted = useMemo(() => [...(runs.data?.runs ?? [])].sort((a, b) => a.startedAt - b.startedAt), [runs.data]);
  const recipeName = (id: string | null) => recipes.data?.recipes.find((r) => r.id === id)?.name;
  const working = !!phone.activeRunId;
  const activeRun = sorted.find((r) => r.id === phone.activeRunId) ?? null;
  const activeLive = useLiveEvents(activeRun?.id ?? null);

  const items = useMemo<Item[]>(() => {
    const list: Item[] = [
      ...sorted.map((run) => ({ key: `run:${run.id}`, at: run.startedAt, kind: "task" as const, run })),
      ...pending.map((p) => ({ key: `pending:${p.id}`, at: p.at, kind: "pending" as const, pending: p })),
      ...[...setupNotes(phone), ...(notes ?? [])].map((note, i) => ({ key: `note:${note.at}:${i}:${note.text}`, at: note.at, kind: "system" as const, note })),
    ];
    return list.sort((a, b) => a.at - b.at);
  }, [sorted, pending, phone, notes]);
  const isNew = useFirstSeen(items.map((i) => i.key));
  const { scroller, onScroll, behind, toBottom } = useStickToBottom(`${items.length}:${activeLive.length}:${phone.activeRunId}`);

  const send = useCallback(async (prompt: string) => {
    void askForNotifications();
    const p: Pending = { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, prompt, at: Date.now(), state: "sending" };
    setPending((list) => [...list, p]);
    setDraft("");
    setNotice(null);
    try {
      if (phone.paused) await api.resume(phone.id);
      const { runId } = await api.startRun({ phoneId: phone.id, prompt });
      const run: Run = { id: runId, rigId: phone.clicker.id ?? phone.hubId, kind: "agent", status: "queued", prompt, recipeId: null,
        recipeVersion: null, summary: null, startedAt: p.at, endedAt: null, phoneId: phone.id, phoneName: phone.name };
      qc.setQueryData<RunListResponse>(keys.runs(phone.id), (old) => (old ? old : { runs: [] }));
      putRun(qc, run);
      patchPhone(qc, phone.id, (x) => ({ ...x, paused: false, activeRunId: runId,
        lastActivity: { runId, text: prompt, status: "queued", at: p.at } }));
      setPending((list) => list.filter((x) => x.id !== p.id));
      void qc.invalidateQueries({ queryKey: keys.runs() });
    } catch (e) {
      if (isNeedsClicker(e)) {
        // Not an error to show: the banner takes the composer's place with the one thing to do.
        setPending((list) => list.filter((x) => x.id !== p.id));
        setDraft(prompt);
        void qc.invalidateQueries({ queryKey: keys.phones });
        return;
      }
      setPending((list) => list.map((x) => (x.id === p.id ? { ...x, state: "failed", error: errorText(e) } : x)));
    }
  }, [phone, qc]);

  const stop = useCallback(async () => {
    if (!phone.activeRunId || stopping) return;
    setStopping(true);
    try {
      await api.stop(phone.id);
      patchPhone(qc, phone.id, (x) => ({ ...x, paused: true }));
    } catch (e) {
      setNotice(errorText(e));
    } finally {
      setStopping(false);
    }
  }, [phone, qc, stopping]);

  useEffect(() => {
    const onStop = () => void stop();
    window.addEventListener(STOP_TASK, onStop);
    return () => window.removeEventListener(STOP_TASK, onStop);
  }, [stop]);

  // Esc closes the overlay panel (below 1200 px), never a task.
  useEffect(() => {
    if (wide || !overlayPanel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !sheetOpen()) setOverlayPanel(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [wide, overlayPanel]);

  const togglePanel = () => (wide ? setPanelOpen(!panelPref) : setOverlayPanel(!overlayPanel));
  const anyClicker = allPhones.some((p) => p.clicker.state !== "none");
  const block = composerBlock(phone, !anyClicker);
  const retry = (p: Pending) => {
    setPending((list) => list.filter((x) => x.id !== p.id));
    void send(p.prompt);
  };

  return (
    <div className="conversation-layout" data-panel={panelOpen ? "open" : "closed"}>
      <section className="conversation" aria-label={`Conversation with ${phone.name}`}>
        <header className="convo-head">
          {compact ? <Button kind="icon" size="sm" aria-label="All phones" onClick={() => navigate("/")} icon={<ChevronLeft size={20} />} /> : null}
          <div className="convo-title">
            <h1 className="title">{phone.name}</h1>
            <p className="convo-status"><LoopMini phone={phone} size={22} />{headerLine(phone)}</p>
          </div>
          <div className="convo-tools">
            <Button kind="icon" size="sm" aria-label={`Switch phone (${modKey()}K)`} title={`Switch phone (${modKey()}K)`} onClick={shell.switcher}
              icon={<Search size={18} />} />
            <Button kind="icon" size="sm" aria-label="Take control (large screen)" title="Take control (large screen)"
              onClick={() => navigate(`/phones/${encodeURIComponent(phone.id)}/screen`)} icon={<Maximize2 size={18} />} />
            <Button kind="icon" size="sm" aria-label={panelOpen ? "Hide the phone panel" : "Show the phone panel"} aria-pressed={panelOpen}
              onClick={togglePanel} icon={<PanelRight size={18} />} />
          </div>
        </header>

        <div className="messages" ref={scroller} onScroll={onScroll}>
          <div className="messages-col" aria-live="off">
            {items.length === 0 ? (
              <p className="convo-empty">Tell the AI what to do on {phone.name}. It taps and types through the Phonepilot Keyboard, and you watch it here.</p>
            ) : null}
            {items.map((item) => {
              const live = isNew(item.key);
              if (item.kind === "system") return <SystemMessage key={item.key} note={item.note} live={live} />;
              if (item.kind === "pending") {
                return <MyMessage key={item.key} text={item.pending.prompt} at={item.pending.at} state={item.pending.state} error={item.pending.error}
                  onRetry={() => retry(item.pending)} live={live} />;
              }
              const run = item.run;
              const text = run.prompt ?? `Routine: ${recipeName(run.recipeId) ?? "a saved routine"}`;
              return (
                <div key={item.key} className="task" data-run={run.id}>
                  <MyMessage text={text} at={run.startedAt} state="sent" live={live} />
                  <TaskReply run={run} live={live || ACTIVE_STATUSES.has(run.status)} onTryAgain={(prompt) => void send(prompt)} />
                </div>
              );
            })}
          </div>
        </div>

        {behind ? (
          <Button kind="primary" size="sm" className="new-messages" icon={<ArrowDown size={16} />} onClick={toBottom}>New messages</Button>
        ) : null}

        {notice ? <p className="composer-notice" role="alert">{notice}</p> : null}
        {phone.paused && !working && !block ? (
          <p className="composer-notice" role="status">
            The AI was stopped on {phone.name}. Your next task carries on.
          </p>
        ) : null}
        <Composer phone={phone} draft={draft} onDraft={setDraft} onSend={(t) => void send(t)} onStop={() => void stop()} working={working}
          stopping={stopping} chips={chipsFor(phone, [...sorted].reverse())} block={block} onAttach={() => shell.attach(phone.id)}
          onUseHere={() => use.mutate(undefined, { onError: (e) => setNotice(errorText(e)) })} useBusy={use.isPending} />
      </section>

      {panelOpen ? (
        <>
          {!wide ? <div className="panel-scrim" onClick={() => setOverlayPanel(false)} aria-hidden /> : null}
          <RightPanel phone={phone} onAttach={() => shell.attach(phone.id)}
            onUsb={() => shell.attach(phone.id, { usb: true })} onFirmware={() => shell.firmware(phone.id)} onClose={togglePanel} />
        </>
      ) : null}
    </div>
  );
}
