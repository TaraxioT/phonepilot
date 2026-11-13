import type { Platform, RigStatus } from "@esp-auto/contracts";
import { useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { usePutRigStatus, useRigs, useRuns, useStartRun } from "../api";
import { ErrorNote } from "../components/ErrorNote";
import { LiveRun } from "../components/LiveRun";
import { RigDock } from "../components/RigDock";
import { Led, PHASE_LABEL, rigPhase } from "../components/StatusBadge";
import { useRigSocket, useRigSocketEffects } from "../ws";

const LAST_RIG_KEY = "esp-auto:rig";

/** Router state for "Ask again": the task text never goes into the URL. */
export type AskState = { rig?: string; task?: string };

export const suggestions = (platform: Platform) => [
  platform === "ios" ? "What iOS version am I on?" : "What Android version am I on?",
  "Set an alarm for 7:00",
  "Turn on Do Not Disturb",
];

function readLastRig(): string | null {
  try {
    return localStorage.getItem(LAST_RIG_KEY);
  } catch {
    return null;
  }
}
function writeLastRig(id: string) {
  try {
    localStorage.setItem(LAST_RIG_KEY, id);
  } catch {
    /* private mode: the default pick still works */
  }
}

/** Why a task can't start right now, in words; null when it can. */
function blocker(name: string, s: RigStatus): string | null {
  if (s.paused) return `${name} is paused. Resume it below to send tasks.`;
  if (s.activeRunId) return `${name} is busy with a task. Wait for it, or stop it below.`;
  return null;
}

export function Home() {
  const rigs = useRigs();
  const ask = (useLocation().state ?? {}) as AskState;
  const list = rigs.data?.rigs ?? [];
  const [picked, setPicked] = useState<string | null>(() => ask.rig ?? readLastRig());
  const rig = list.find((r) => r.id === picked) ?? (list.length === 1 ? list[0] : list.find((r) => r.status.bridge.online && r.status.phone.online) ?? list[0]);
  const rigId = rig?.id ?? null;

  const live = useRigSocket(rigId);
  const put = usePutRigStatus();
  useRigSocketEffects(rigId, { status: put });
  const status = live.status ?? rig?.status;

  const [prompt, setPrompt] = useState(() => ask.task ?? "");
  const [started, setStarted] = useState<{ rigId: string; runId: string } | null>(null);
  const start = useStartRun();
  const runs = useRuns(rigId ?? undefined);
  const box = useRef<HTMLTextAreaElement>(null);


  const pick = (id: string) => {
    setPicked(id);
    start.reset();
    writeLastRig(id);
  };

  if (rigs.error) return <ErrorNote error={rigs.error} action="Loading your phones" />;
  if (!rigs.data) return <p className="muted">Loading…</p>;
  if (!rig || !status) {
    return (
      <section className="home stack">
        <h1 className="ask-title">What should your phone do?</h1>
        <p className="empty">No phone is set up yet. <Link to="/rigs">Add one</Link>, then pair it with the PhoneBridge app.</p>
      </section>
    );
  }

  const shownRun = status.activeRunId ?? (started?.rigId === rig.id ? started.runId : null) ?? runs.data?.runs[0]?.id ?? null;
  const why = blocker(rig.name, status);
  const offline = !status.bridge.online || !status.phone.online;
  const canSend = !why && !!prompt.trim() && !start.isPending;

  const send = () => {
    if (!canSend) return;
    start.mutate({ rigId: rig.id, prompt: prompt.trim() }, {
      onSuccess: ({ runId }) => {
        setStarted({ rigId: rig.id, runId });
        setPrompt("");
        // On a phone the live task is below the fold: bring it up so the user watches it happen.
        requestAnimationFrame(() => document.querySelector(".live")?.scrollIntoView?.({ behavior: "smooth", block: "start" }));
      },
    });
  };

  return (
    <section className="home">
      <form className="ask" aria-label="New task" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <label htmlFor="task" className="ask-title">What should your phone do?</label>
        {list.length > 1 ? (
          <div role="radiogroup" aria-label="Phone" className="rig-pick">
            {list.map((r) => {
              const s = r.id === rig.id ? status : r.status;
              const phase = rigPhase(s);
              return (
                <label key={r.id} className="rig-chip" data-checked={r.id === rig.id}>
                  <input type="radio" name="rig" value={r.id} checked={r.id === rig.id} onChange={() => pick(r.id)} />
                  <Led state={phase === "offline" ? "offline" : phase === "paused" ? "warn" : "online"}>{r.name}</Led>
                  <span className="rig-chip-phase">{PHASE_LABEL[phase]}</span>
                </label>
              );
            })}
          </div>
        ) : (
          <p className="rig-one" aria-label="Phone">
            <Led state={offline ? "offline" : status.paused ? "warn" : "online"}>{rig.name}</Led>
            <span className="rig-chip-phase">{PHASE_LABEL[rigPhase(status)]}</span>
          </p>
        )}
        <div className="ask-box">
          <textarea id="task" ref={box} value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3} maxLength={4000}
            enterKeyHint="send" placeholder={`Tell ${rig.name} what to do, in plain words`}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); }
            }} />
          <button type="submit" className="btn ask-send" disabled={!canSend}>
            {start.isPending ? "Sending…" : "Send"}
          </button>
        </div>
        <ul className="chips" aria-label="Suggestions">
          {suggestions(rig.platform).map((s) => (
            <li key={s}>
              <button type="button" className="chip" onClick={() => { setPrompt(s); box.current?.focus(); }}>{s}</button>
            </li>
          ))}
        </ul>
        {why ? <p className="ask-note warn-text">{why}</p>
          : offline ? <p className="ask-note warn-text">{rig.name} is offline. Open the PhoneBridge app on it and check the board is powered.</p>
          : <p className="ask-note small muted">Taps on buttons like Send, Pay or Delete wait for your approval.</p>}
        <ErrorNote error={start.error} action="Sending the task" />
      </form>

      {shownRun ? <LiveRun key={shownRun} runId={shownRun} rigName={rig.name} /> : (
        <p className="empty">Nothing has run on {rig.name} yet. Try one of the suggestions.</p>
      )}

      <RigDock rigId={rig.id} status={status} />
    </section>
  );
}
