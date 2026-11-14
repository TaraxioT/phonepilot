import type { Platform, RigStatus } from "@esp-auto/contracts";
import { useRef, useState } from "react";
import { useLocation } from "react-router";
import { usePutRigStatus, useRigs, useRuns, useStartRun } from "../api";
import { ErrorNote } from "../components/ErrorNote";
import { LiveRun } from "../components/LiveRun";
import { RigDock } from "../components/RigDock";
import { RunnerStatus } from "../components/RunnerStatus";
import { AddPhone } from "../components/AddPhone";
import { Lamp } from "../components/Lamp";
import { PrimaryButton } from "../components/PrimaryButton";
import { PHASE_LABEL, PHASE_LAMP, rigPhase } from "../components/StatusBadge";
import { activePlatform, rigLabel } from "../format";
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
  // Adding the first phone puts it in the list at once; keep the pairing card up until the user closes it.
  const [pairing, setPairing] = useState(false);


  const pick = (id: string) => {
    setPicked(id);
    start.reset();
    writeLastRig(id);
  };

  if (rigs.error) return <ErrorNote error={rigs.error} action="Loading your phones" />;
  if (!rigs.data) return <p className="muted">Loading…</p>;
  if (!rig || !status || pairing) {
    return (
      <section className="home welcome">
        <div className="welcome-head on-mat">
          <p className="legend">Start here</p>
          <h1 className="display">Add your first phone</h1>
          <p className="lede">esp-auto works a real phone for you. Add one, scan the code with the phone's camera, and the PhoneBridge app sets it up.</p>
        </div>
        <AddPhone buttonClassName="welcome-add" onPairing={setPairing} />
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
      <form className="card ask" aria-label="New task" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <label htmlFor="task" className="ask-title display">What should your phone do?</label>
        {list.length > 1 ? (
          <div role="radiogroup" aria-label="Phone" className="rig-pick">
            {list.map((r) => {
              const s = r.id === rig.id ? status : r.status;
              const phase = rigPhase(s);
              return (
                <label key={r.id} className="rig-chip" data-checked={r.id === rig.id}>
                  <input type="radio" name="rig" value={r.id} checked={r.id === rig.id} onChange={() => pick(r.id)} />
                  <Lamp state={PHASE_LAMP[phase]} className="rig-chip-name">{rigLabel(r.name, s)}</Lamp>
                  <span className="rig-chip-phase">{PHASE_LABEL[phase]}</span>
                </label>
              );
            })}
          </div>
        ) : (
          <p className="rig-one" aria-label="Phone">
            <Lamp state={PHASE_LAMP[rigPhase(status)]} className="rig-chip-name">{rigLabel(rig.name, status)}</Lamp>
            <span className="rig-chip-phase">{PHASE_LABEL[rigPhase(status)]}</span>
          </p>
        )}
        <textarea id="task" className="ask-input" ref={box} value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3} maxLength={4000}
          enterKeyHint="send" placeholder={`Tell ${rig.name} what to do, in plain words`}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); }
          }} />
        <PrimaryButton type="submit" className="ask-send" disabled={!canSend}>
          {start.isPending ? "Sending…" : "Send"}
        </PrimaryButton>
        <ul className="chips" aria-label="Suggestions">
          {suggestions(activePlatform(rig.platform, status)).map((s) => (
            <li key={s}>
              <button type="button" className="chip" onClick={() => { setPrompt(s); box.current?.focus(); }}>{s}</button>
            </li>
          ))}
        </ul>
        {why ? <p className="note" data-tone="warn">{why}</p>
          : offline ? <p className="note" data-tone="warn">{rig.name} is offline. Open the PhoneBridge app on it and check the board is powered.</p>
          : null}
        <RunnerStatus />
        <ErrorNote error={start.error} action="Sending the task" />
      </form>

      {shownRun ? <LiveRun key={shownRun} runId={shownRun} rigName={rig.name} /> : (
        <p className="empty on-mat">Nothing has run on {rig.name} yet. Try one of the suggestions.</p>
      )}

      <RigDock rigId={rig.id} status={status} />
    </section>
  );
}
